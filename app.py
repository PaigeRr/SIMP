from __future__ import annotations

import hashlib
import heapq
import io
import json
import os
import secrets
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Form, HTTPException, Request, Response, UploadFile, File, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
TOKEN_COOKIE = 'atlastable_device'
DEFAULT_CATEGORIES = [
    {'id': 'city', 'name': 'City', 'icon': '✦', 'color': '#d7ad62'},
    {'id': 'village', 'name': 'Village', 'icon': '⌂', 'color': '#8bbb99'},
    {'id': 'dungeon', 'name': 'Dungeon', 'icon': '◆', 'color': '#d78985'},
    {'id': 'landmark', 'name': 'Landmark', 'icon': '▲', 'color': '#a5b6d9'},
    {'id': 'wilderness', 'name': 'Wilderness', 'icon': '✿', 'color': '#9cba78'},
    {'id': 'quest', 'name': 'Quest', 'icon': '!', 'color': '#c4a5db'},
]
PALETTE = ['#d7ad62', '#8bbb99', '#d78985', '#a5b6d9', '#c4a5db', '#84c4cb', '#dfa77e']
ICONS = ['●', '◆', '✦', '▲', '⌂', '✿', '!', '★', '⚑', '✚', '☾', '♜']


def uid():
    return uuid.uuid4().hex


def now():
    return datetime.now(timezone.utc).isoformat()


def fail(status, message):
    raise HTTPException(status_code=status, detail=message)


def clean(value, limit, label):
    value = value.strip()
    if not value or len(value) > limit:
        fail(400, f'{label} must be 1–{limit} characters.')
    return value


class HostKey(BaseModel):
    key: str = Field(max_length=200)


class CategoryInput(BaseModel):
    name: str = Field(max_length=48)
    icon: str = '●'
    color: str = '#d7ad62'


class TabInput(BaseModel):
    title: str = Field(max_length=60)
    text: str = Field(default='', max_length=12000)


class NodeInput(BaseModel):
    title: str = Field(max_length=100)
    category: str
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    tabs: list[TabInput] = Field(min_length=1, max_length=30)
    hidden: bool | None = None
    group_id: str | None = None


class SessionInput(BaseModel):
    name: str = Field(max_length=80)
    map_id: str | None = None


class SessionRename(BaseModel):
    name: str = Field(max_length=80)


class MapChoice(BaseModel):
    map_id: str | None = None


class MessageInput(BaseModel):
    session_id: str
    text: str = Field(max_length=2000)
    sprite_id: str | None = None


class QuestInput(BaseModel):
    title: str = Field(max_length=100)
    description: str = Field(default='', max_length=12000)
    days_left: int = Field(ge=-1000000, le=1000000)
    all_players: bool = True
    assignees: list[str] = Field(default_factory=list, max_length=1000)
    group_ids: list[str] = Field(default_factory=list, max_length=1000)
    map_id: str | None = None
    node_id: str | None = None
    completed: bool = False


class QuestMessageInput(BaseModel):
    text: str = Field(max_length=2000)
    sprite_id: str | None = None


class CampaignTimeInput(BaseModel):
    delta: int = Field(ge=-1000000, le=1000000)


class RouteInput(BaseModel):
    a: str
    b: str
    days: int = Field(ge=1, le=1000000)


class MoveInput(BaseModel):
    destination_id: str
    expected_days: int | None = Field(default=None, ge=0, le=1000000)


class GroupMoveInput(MoveInput):
    sprite_ids: list[str] = Field(min_length=1, max_length=1000)


class SpriteGroupInput(BaseModel):
    name: str = Field(max_length=80)


class LocationGroupInput(BaseModel):
    name: str = Field(max_length=80)


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.path.mkdir(parents=True, exist_ok=True)
        self.uploads = self.path / 'uploads'
        self.uploads.mkdir(exist_ok=True)
        self.file = self.path / 'campaign.json'
        key_file = self.path / 'host_key.txt'
        if not key_file.exists():
            key_file.write_text(secrets.token_urlsafe(15) + '\n', encoding='utf-8')
            try: key_file.chmod(0o600)
            except OSError: pass
        self.key = key_file.read_text(encoding='utf-8').strip()
        self.lock = threading.RLock()
        if self.file.exists():
            self.data = json.loads(self.file.read_text(encoding='utf-8'))
        else:
            session = {'id': uid(), 'name': 'Session 1', 'created_at': now(), 'map_id': None, 'messages': []}
            self.data = {'schema': 4, 'profiles': {}, 'devices': {}, 'categories': DEFAULT_CATEGORIES.copy(),
                         'maps': {}, 'sessions': {session['id']: session}, 'active_session': session['id'],
                         'quests': {}, 'campaign_day': 1, 'routes': {}, 'sprites': {}, 'movements': {}, 'sprite_groups': {}, 'location_groups': {}, 'revision': 0}
            self.save()
        defaults = {'quests': {}, 'campaign_day': 1, 'routes': {}, 'sprites': {}, 'movements': {}, 'sprite_groups': {}, 'location_groups': {}}
        if any(key not in self.data for key in defaults) or self.data.get('schema', 1) < 4:
            for key, value in defaults.items():
                self.data.setdefault(key, value)
            self.data['schema'] = max(self.data.get('schema', 1), 4)
            self.save()

    def save(self):
        self.data['revision'] += 1
        temp = self.file.with_suffix('.tmp')
        with temp.open('w', encoding='utf-8') as f:
            json.dump(self.data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, self.file)
        try: self.file.chmod(0o600)
        except OSError: pass

    def profile(self, request, required=True, host=False):
        token = request.cookies.get(TOKEN_COOKIE, '')
        key = hashlib.sha256(token.encode()).hexdigest()
        profile_id = self.data['devices'].get(key)
        profile = self.data['profiles'].get(profile_id)
        if not profile and required:
            fail(401, 'Create a player profile first.')
        if host and (not profile or profile['role'] != 'host'):
            fail(403, 'Host access is required.')
        return profile

    def public_profile(self, profile):
        return dict(profile) if profile else None

    def find(self, table, item_id):
        item = self.data[table].get(item_id)
        if item is None:
            fail(404, f'{table.rstrip("s").capitalize()} not found.')
        return item

    def group_ids(self, ids):
        if not isinstance(ids, list) or len(ids) > 1000 or any(not isinstance(g, str) for g in ids):
            fail(400, 'Select valid sprite groups.')
        ids = list(dict.fromkeys(ids))
        if any(g not in self.data['sprite_groups'] for g in ids):
            fail(400, 'A selected sprite group no longer exists.')
        return ids

    def assigned_profiles(self, quest):
        groups = set(quest.get('group_ids', []))
        group_owners = [s.get('owner_id') for s in self.data['sprites'].values()
                        if groups.intersection(s.get('group_ids', []))]
        return list(dict.fromkeys([*quest['assignees'],
                                   *(p for p in group_owners if p in self.data['profiles'])]))

    def quest_visible(self, quest, profile):
        return bool(profile and (profile['role'] == 'host' or quest['all_players']
                                 or profile['id'] in self.assigned_profiles(quest)))

    def quest_for(self, quest_id, profile):
        quest = self.data['quests'].get(quest_id)
        if not quest or not self.quest_visible(quest, profile):
            fail(404, 'Quest not found or no longer assigned to you.')
        return quest

    def chat_message(self, profile, text, sprite_id=None):
        message = {'id': uid(), 'profile_id': profile['id'],
                   'text': clean(text, 2000, 'Message'), 'created_at': now()}
        if sprite_id is not None:
            sprite = self.data['sprites'].get(sprite_id)
            if not sprite or not (sprite.get('owner_id') == profile['id']
                                  or (profile['role'] == 'host' and not sprite.get('owner_id'))):
                fail(403, 'You can only chat as your own sprites.')
            message.update(sprite_id=sprite['id'], sprite_name=sprite['name'],
                           sprite_image=sprite.get('image', ''))
        return message

    def quest_summary(self, quest, profile=None):
        left = quest['due_day'] - self.data['campaign_day']
        result = {**{k: v for k, v in quest.items() if k != 'messages'}, 'days_left': left,
                'group_ids': quest.get('group_ids', []),
                'assigned_profile_ids': self.assigned_profiles(quest),
                'group_names': [self.data['sprite_groups'][g]['name'] for g in quest.get('group_ids', [])
                                if g in self.data['sprite_groups']]}
        if profile and profile['role'] != 'host' and quest['node_id'] and not self.node_visible(quest['map_id'], quest['node_id']):
            result.update(map_id=None, node_id=None)
        return result

    def node_visible(self, map_id, node_id):
        item = self.data['maps'].get(map_id)
        return bool(item and any(n['id'] == node_id and not n.get('hidden', False) for n in item['nodes']))

    def map_summary(self, item, profile):
        if profile['role'] == 'host':
            return item
        return {**item, 'nodes': [n for n in item['nodes'] if not n.get('hidden', False)]}

    def location_groups_for(self, profile):
        groups = self.data['location_groups']
        if profile['role'] == 'host':
            return list(groups.values())
        visible = {n.get('group_id') for m in self.data['maps'].values()
                   for n in m['nodes'] if not n.get('hidden', False)}
        return [g for g in groups.values() if g['id'] in visible]

    def search_sprite_visible(self, sprite, profile):
        if profile['role'] == 'host':
            return True
        return not self.sprite_hidden_on_map(sprite) and (
            sprite.get('owner_id') == profile['id'] or bool(sprite['map_id'] and sprite['node_id']))

    def search(self, profile, query, offset, limit):
        terms = query.casefold().split()
        if not terms:
            return {'total': 0, 'results': [], 'next_offset': None, 'revision': self.data['revision']}
        results = []
        d = self.data
        categories = {c['id']: c['name'] for c in d['categories']}
        def match(*values):
            haystack = ' '.join(str(value or '') for value in values).casefold()
            return all(term in haystack for term in terms)
        def excerpt(value):
            text = ' '.join(str(value or '').split())
            folded = text.casefold()
            hits = [folded.find(term) for term in terms if term in folded]
            start = max(0, min(hits)-45) if hits else 0
            end = min(len(text), start+210)
            return ('…' if start else '') + text[start:end] + ('…' if end < len(text) else '')
        def add(kind, section, title, context, snippet, **fields):
            results.append({'kind': kind, 'section': section, 'title': title, 'context': context,
                            'snippet': excerpt(snippet), **fields})
        for m in d['maps'].values():
            for n in m['nodes']:
                if n.get('hidden', False) and profile['role'] != 'host':
                    continue
                category = categories.get(n['category'], 'Location')
                group = d['location_groups'].get(n.get('group_id'), {}).get('name', '')
                common = (n['title'], category, group, m['name'])
                for i, tab in enumerate(n['tabs']):
                    tab_fields = (tab['title'], tab['text'])
                    if not match(*common, *tab_fields):
                        continue
                    if i and match(*common) and not match(*tab_fields):
                        continue
                    context = ' · '.join(filter(None, [m['name'], group, tab['title']]))
                    add('node', 'Locations · '+category, n['title'], context, tab['text'] or tab['title'],
                        map_id=m['id'], node_id=n['id'], tab_index=i, tab_title=tab['title'],
                        hidden=bool(n.get('hidden', False)))
        for sprite in d['sprites'].values():
            if not self.search_sprite_visible(sprite, profile):
                continue
            desc = sprite.get('public_description', '')
            owner = d['profiles'].get(sprite.get('owner_id'), {}).get('name', 'Host-managed')
            map_name = d['maps'].get(sprite['map_id'], {}).get('name', '')
            if match(sprite['name'], desc, owner, map_name):
                add('sprite', 'Sprites', sprite['name'], ' · '.join(filter(None, [owner, map_name])),
                    desc, sprite_id=sprite['id'], hidden=self.sprite_hidden_on_map(sprite))
        for q in d['quests'].values():
            if not self.quest_visible(q, profile):
                continue
            if match(q['title'], q.get('description')):
                add('quest', 'Quests', q['title'], 'Quest description', q.get('description', ''), quest_id=q['id'])
        def chat_hits(kind, section, item, title, id_key):
            for message in item.get('messages', []):
                sender = d['profiles'].get(message['profile_id'], {}).get('name', 'Unknown player')
                speaker = message.get('sprite_name') or sender
                if match(message['text'], speaker, sender, title):
                    context = title + (' · via '+sender if speaker != sender else '')
                    add(kind, section, speaker, context, message['text'],
                        **{id_key: item['id']}, message_id=message['id'], created_at=message['created_at'])
        for session in d['sessions'].values():
            chat_hits('session_message', 'Session chat', session, session['name'], 'session_id')
        for q in d['quests'].values():
            if self.quest_visible(q, profile):
                chat_hits('quest_message', 'Quest chat', q, q['title'], 'quest_id')
        order = {'node': 0, 'sprite': 1, 'quest': 2, 'session_message': 3, 'quest_message': 4}
        results.sort(key=lambda r: (order[r['kind']], r['section'].casefold(),
                                    r['created_at'] if 'created_at' in r else r['title'].casefold(),
                                    r.get('map_id', ''), r.get('tab_index', 0)))
        end = offset + limit
        return {'total': len(results), 'results': results[offset:end], 'revision': d['revision'],
                'next_offset': end if end < len(results) else None}

    def node(self, map_id, node_id):
        m = self.find('maps', map_id)
        n = next((n for n in m['nodes'] if n['id'] == node_id), None)
        if not n:
            fail(404, 'Location not found on this map.')
        return n

    def plan(self, map_id, origin, destination):
        self.node(map_id, origin)
        self.node(map_id, destination)
        if origin == destination:
            return []
        graph = {}
        for route in self.data['routes'].values():
            if route['map_id'] != map_id:
                continue
            a, b, days = route['a'], route['b'], route['days']
            graph.setdefault(a, []).append((b, days))
            graph.setdefault(b, []).append((a, days))
        distances = {origin: 0}
        previous = {}
        heap = [(0, origin)]
        while heap:
            distance, here = heapq.heappop(heap)
            if distance != distances.get(here):
                continue
            if here == destination:
                break
            for there, days in sorted(graph.get(here, [])):
                candidate = distance + days
                if candidate < distances.get(there, float('inf')):
                    distances[there] = candidate
                    previous[there] = (here, days)
                    heapq.heappush(heap, (candidate, there))
        if destination not in distances:
            fail(400, 'No established path connects these locations. Add a travel route first.')
        legs = []
        here = destination
        while here != origin:
            before, days = previous[here]
            legs.append({'from_id': before, 'to_id': here, 'days': days})
            here = before
        return list(reversed(legs))

    def movement_ids(self, movement):
        return movement.get('sprite_ids') or [movement['sprite_id']]

    def movement_members(self, movement):
        return [self.find('sprites', sid) for sid in self.movement_ids(movement)]

    def movement_for(self, sprite_id):
        return next((m for m in self.data['movements'].values() if sprite_id in self.movement_ids(m)), None)

    def active_move(self, sprite_id):
        movement = self.movement_for(sprite_id)
        return movement if movement and movement['status'] == 'in_progress' else None

    def group_members(self, ids):
        unique = list(dict.fromkeys(ids))
        if not unique or len(unique) > 1000:
            fail(400, 'Select at least one sprite.')
        return [self.find('sprites', sid) for sid in unique]

    def colocated(self, sprites):
        leader = sprites[0]
        if not leader['map_id'] or not leader['node_id']:
            fail(400, 'Place all selected sprites before arranging travel.')
        if any((s['map_id'], s['node_id']) != (leader['map_id'], leader['node_id']) for s in sprites):
            fail(409, 'All selected sprites must be at the same location.')
        return leader

    def group_move_plan(self, ids, destination):
        sprites = self.group_members(ids)
        if any(self.active_move(s['id']) for s in sprites):
            fail(409, 'A selected sprite is already traveling. Finish or cancel that journey first.')
        leader = self.colocated(sprites)
        if leader['node_id'] == destination:
            fail(400, 'These sprites are already at that location.')
        legs = self.plan(leader['map_id'], leader['node_id'], destination)
        selected = {s['id'] for s in sprites}
        pending = [move for move in self.data['movements'].values()
                   if selected.intersection(self.movement_ids(move))]
        would_split = any(not set(self.movement_ids(move)).issubset(selected) for move in pending)
        return {'legs': legs, 'days': sum(leg['days'] for leg in legs),
                'can_queue': not pending, 'can_move_now': not would_split,
                'queue_note': (('Some selected sprites are already queued. Remove their orders before queuing another.' +
                                (' Executing now leaves those orders pending.' if not would_split else '')) if pending else ''),
                'move_note': ('Select the entire queued group or cancel its order before moving part of it.' if would_split else '')}

    def move_plan(self, sprite, destination):
        return self.group_move_plan([sprite['id']], destination)

    def enqueue_sprites(self, ids, body):
        sprites = self.group_members(ids)
        plan = self.group_move_plan(ids, body.destination_id)
        if not plan['can_queue']:
            fail(409, plan['queue_note'])
        if body.expected_days is not None and body.expected_days != plan['days']:
            fail(409, 'Travel time changed. Select the destination again.')
        move = {'id': uid(), 'sprite_id': sprites[0]['id'],
                'sprite_ids': [s['id'] for s in sprites], 'destination_id': body.destination_id,
                'status': 'pending', 'created_at': now()}
        self.data['movements'][move['id']] = move
        self.save()
        return self.movement_summary(move)

    def move_sprites_now(self, ids, body):
        sprites = self.group_members(ids)
        plan = self.group_move_plan(ids, body.destination_id)
        if not plan['can_move_now']:
            fail(409, plan['move_note'])
        delta = plan['days']
        if body.expected_days is not None and body.expected_days != delta:
            fail(409, 'Travel time changed. Select the destination again.')
        self.check_time(delta)
        completed = self.advance_active(delta)
        for sprite in sprites:
            sprite['node_id'] = body.destination_id
        self.data['campaign_day'] += delta
        self.save()
        return {'delta': delta, 'campaign_day': self.data['campaign_day'],
                'completed': [*(s['id'] for s in sprites), *completed]}

    def movement_position(self, sprite, movement):
        remaining = movement['elapsed']
        for leg in movement['legs']:
            a = self.node(sprite['map_id'], leg['from_id'])
            if remaining < leg['days']:
                b = self.node(sprite['map_id'], leg['to_id'])
                f = remaining / leg['days']
                return a['x']+(b['x']-a['x'])*f, a['y']+(b['y']-a['y'])*f, a['id']
            remaining -= leg['days']
        n = self.node(sprite['map_id'], movement['destination_id'])
        return n['x'], n['y'], n['id']

    def can_edit_sprite(self, sprite, profile):
        return bool(profile and (profile['role'] == 'host' or sprite.get('owner_id') == profile['id']))

    def sprite_hidden_on_map(self, sprite):
        if sprite.get('hidden', False):
            return True
        map_id, node_id = sprite['map_id'], sprite['node_id']
        if not map_id or not node_id:
            return False
        movement = self.active_move(sprite['id'])
        if movement:
            remaining = movement['elapsed']
            for leg in movement['legs']:
                if remaining < leg['days']:
                    return not all(self.node_visible(map_id, nid) for nid in (leg['from_id'], leg['to_id']))
                remaining -= leg['days']
            return not self.node_visible(map_id, movement['destination_id'])
        return not self.node_visible(map_id, node_id)

    def sprite_summary(self, sprite, profile):
        owner_id = sprite.get('owner_id')
        owner = self.data['profiles'].get(owner_id)
        result = {k: v for k, v in sprite.items() if k not in ('private_notes', 'group_ids')}
        if profile['role'] == 'host':
            result['group_ids'] = sprite.get('group_ids', [])
        result.update(owner_id=owner_id, owner_name=owner['name'] if owner else None,
                      public_description=sprite.get('public_description', ''),
                      placed=bool(sprite['map_id'] and sprite['node_id']),
                      hidden=bool(sprite.get('hidden', False)), map_hidden=self.sprite_hidden_on_map(sprite))
        if self.can_edit_sprite(sprite, profile):
            result['private_notes'] = sprite.get('private_notes', '')
        if profile['role'] != 'host' and result['map_hidden']:
            return {**result, 'map_id': None, 'node_id': None, 'placed': False,
                    'x': None, 'y': None, 'in_transit': False}
        if not result['placed']:
            return {**result, 'x': None, 'y': None, 'in_transit': False}
        movement = self.active_move(sprite['id'])
        if movement:
            x, y, _ = self.movement_position(sprite, movement)
            return {**result, 'node_id': None, 'x': x, 'y': y, 'in_transit': True}
        n = self.node(sprite['map_id'], sprite['node_id'])
        return {**result, 'x': n['x'], 'y': n['y'], 'in_transit': False}

    def movement_role(self, sprites):
        return 'player' if any(s['role'] == 'player' for s in sprites) else 'npc'

    def movement_summary(self, movement):
        sprites = self.movement_members(movement)
        sprite = sprites[0]
        result = {**movement, 'sprite_ids': [s['id'] for s in sprites],
                  'sprite_names': [s['name'] for s in sprites],
                  'sprite_name': sprite['name'] if len(sprites)==1 else f'Group · {len(sprites)} sprites',
                  'role': self.movement_role(sprites),
                  'image': sprite['image'], 'map_id': sprite['map_id']}
        if movement['status'] == 'pending':
            result['source_id'] = sprite['node_id']
            try:
                self.colocated(sprites)
                legs = self.plan(sprite['map_id'], sprite['node_id'], movement['destination_id'])
                result.update(legs=legs, total=sum(l['days'] for l in legs), elapsed=0)
            except HTTPException as e:
                result.update(legs=[], total=None, elapsed=0, error=e.detail)
        result['remaining'] = None if result['total'] is None else result['total']-result['elapsed']
        return result

    def check_time(self, delta):
        if not 1 <= self.data['campaign_day'] + delta <= 1000000:
            fail(400, 'Campaign day must stay between 1 and 1,000,000.')

    def advance_active(self, days):
        completed = []
        for mid, move in list(self.data['movements'].items()):
            if move['status'] != 'in_progress':
                continue
            move['elapsed'] = min(move['total'], move['elapsed']+days)
            if move['elapsed'] == move['total']:
                for sprite in self.movement_members(move):
                    sprite['node_id'] = move['destination_id']
                    completed.append(sprite['id'])
                del self.data['movements'][mid]
        return completed

    def execute_queue(self):
        pending = {}
        active = []
        for mid, move in self.data['movements'].items():
            sprites = self.movement_members(move)
            role = self.movement_role(sprites)
            if move['status'] == 'pending':
                sprite = self.colocated(sprites)
                legs = self.plan(sprite['map_id'], sprite['node_id'], move['destination_id'])
                total = sum(l['days'] for l in legs)
                pending[mid] = (sprite['node_id'], legs, total)
                if total:
                    active.append((role, total))
            else:
                active.append((role, move['total']-move['elapsed']))
        if not self.data['movements']:
            fail(400, 'The movement queue is empty.')
        players = [days for role, days in active if role == 'player']
        delta = min(players) if players else max((days for _, days in active), default=0)
        self.check_time(delta)
        completed = []
        for mid, (origin, legs, total) in pending.items():
            move = self.data['movements'][mid]
            if not total:
                completed.extend(self.movement_ids(move))
                del self.data['movements'][mid]
            else:
                move.update(status='in_progress', source_id=origin, legs=legs, total=total, elapsed=0)
        completed.extend(self.advance_active(delta))
        self.data['campaign_day'] += delta
        return {'delta': delta, 'campaign_day': self.data['campaign_day'], 'completed': completed,
                'remaining': len(self.data['movements'])}

    async def image(self, file: UploadFile, maximum, prefix):
        raw = await file.read(maximum + 1)
        if not raw or len(raw) > maximum:
            fail(400, f'Image must be smaller than {maximum // (1024*1024)} MB.')
        try:
            with Image.open(io.BytesIO(raw)) as im:
                width, height = im.size
                fmt = im.format
                if fmt not in ('PNG', 'JPEG', 'WEBP') or width * height > 65_000_000:
                    fail(400, 'Use a PNG, JPG or WebP image under 65 megapixels.')
                im.verify()
            with Image.open(io.BytesIO(raw)) as im:
                if im.getexif().get(274) in (5, 6, 7, 8):
                    width, height = height, width
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError, ValueError):
            fail(400, 'This file is not a valid supported image.')
        suffix = {'PNG': '.png', 'JPEG': '.jpg', 'WEBP': '.webp'}[fmt]
        filename = prefix + '_' + uid() + suffix
        (self.uploads / filename).write_bytes(raw)
        return '/uploads/' + filename, width, height


def create_app(data_dir=None):
    store = Store(data_dir or os.environ.get('ATLAS_DATA_DIR') or ROOT / 'data')
    app = FastAPI(title='Simple Interactive Map Project', docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store
    app.mount('/static', StaticFiles(directory=ROOT / 'static'), name='static')
    app.mount('/uploads', StaticFiles(directory=store.uploads), name='uploads')

    @app.get('/')
    def index():
        return FileResponse(ROOT / 'static' / 'index.html', headers={'Cache-Control': 'no-cache'})

    @app.get('/api/state')
    def state(request: Request, response: Response):
        response.headers['Cache-Control'] = 'no-store'
        with store.lock:
            profile = store.profile(request, required=False)
            d = store.data
            if not profile:
                return {'me': None, 'revision': d['revision']}
            session = d['sessions'][d['active_session']]
            visible_quests = [q for q in d['quests'].values() if store.quest_visible(q, profile)]
            linked = {}
            if profile['role'] != 'host':
                for q in visible_quests:
                    if q['map_id'] and q['node_id'] and q['map_id'] != session['map_id'] and store.node_visible(q['map_id'], q['node_id']):
                        linked.setdefault(q['map_id'], set()).add(q['node_id'])
            quest_maps = [{**d['maps'][mid], 'nodes': [n for n in d['maps'][mid]['nodes'] if n['id'] in ids]}
                          for mid, ids in linked.items() if mid in d['maps']]
            payload = {'me': store.public_profile(profile), 'revision': d['revision'],
                       'campaign_day': d['campaign_day'],
                       'quests': [store.quest_summary(q, profile) for q in visible_quests],
                       'quest_maps': quest_maps,
                       'categories': d['categories'], 'location_groups': store.location_groups_for(profile),
                       'maps': [store.map_summary(m, profile) for m in d['maps'].values() if profile['role'] == 'host' or m['id'] == session['map_id']],
                       'sessions': [{k:v for k,v in s.items() if k != 'messages'} for s in d['sessions'].values()],
                       'active_session': d['active_session'], 'messages': session['messages'],
                       'session_history': [{'id': s['id'], 'messages': s['messages']} for s in d['sessions'].values()],
                       'profiles': list(d['profiles'].values()),
                       'routes': [r for r in d['routes'].values() if profile['role']=='host'
                                  or (r['map_id']==session['map_id'] and store.node_visible(r['map_id'], r['a'])
                                      and store.node_visible(r['map_id'], r['b']))],
                       'sprites': [store.sprite_summary(s, profile) for s in d['sprites'].values()
                                   if profile['role']=='host' or s.get('owner_id')==profile['id']
                                   or (s['map_id'] is not None and s['map_id']==session['map_id'] and not store.sprite_hidden_on_map(s))]}
            if profile['role']=='host':
                payload['movement_queue'] = [store.movement_summary(m) for m in d['movements'].values()]
                payload['sprite_groups'] = list(d['sprite_groups'].values())
            return json.loads(json.dumps(payload))

    @app.get('/api/search')
    def search(request: Request, response: Response, q: str = Query('', max_length=120),
               offset: int = Query(0, ge=0), limit: int = Query(150, ge=1, le=200)):
        response.headers['Cache-Control'] = 'no-store'
        with store.lock:
            me = store.profile(request)
            return store.search(me, q, offset, limit)

    @app.get('/api/search/nodes/{map_id}/{node_id}')
    def search_node(request: Request, response: Response, map_id: str, node_id: str):
        response.headers['Cache-Control'] = 'no-store'
        with store.lock:
            me = store.profile(request)
            node = store.node(map_id, node_id)
            if me['role'] != 'host' and node.get('hidden', False):
                fail(404, 'Location not found.')
            return {'node': node, 'map_name': store.data['maps'][map_id]['name']}

    @app.get('/api/search/sprites/{sprite_id}')
    def search_sprite(request: Request, response: Response, sprite_id: str):
        response.headers['Cache-Control'] = 'no-store'
        with store.lock:
            me = store.profile(request)
            sprite = store.find('sprites', sprite_id)
            if not store.search_sprite_visible(sprite, me):
                fail(404, 'Sprite not found.')
            return store.sprite_summary(sprite, me)

    @app.post('/api/profile')
    async def profile(request: Request, response: Response, name: str = Form(...),
                      avatar: UploadFile | None = File(None), remove_avatar: bool = Form(False)):
        name = clean(name, 32, 'Username')
        with store.lock:
            me = store.profile(request, required=False)
            if any(p['name'].casefold() == name.casefold() and (not me or p['id'] != me['id']) for p in store.data['profiles'].values()):
                fail(409, 'That username is already taken.')
        avatar_url = None
        if avatar and avatar.filename:
            avatar_url, _, _ = await store.image(avatar, 3 * 1024 * 1024, 'avatar')
        with store.lock:
            me = store.profile(request, required=False)
            if any(p['name'].casefold() == name.casefold() and (not me or p['id'] != me['id']) for p in store.data['profiles'].values()):
                fail(409, 'That username is already taken.')
            if not me:
                token = secrets.token_urlsafe(32)
                me = {'id': uid(), 'name': name, 'avatar': '', 'role': 'player', 'created_at': now()}
                store.data['profiles'][me['id']] = me
                store.data['devices'][hashlib.sha256(token.encode()).hexdigest()] = me['id']
                response.set_cookie(TOKEN_COOKIE, token, max_age=60*60*24*365*5, httponly=True, samesite='strict', secure=False, path='/')
            me['name'] = name
            if remove_avatar: me['avatar'] = ''
            if avatar_url: me['avatar'] = avatar_url
            store.save()
            return dict(me)

    @app.post('/api/host')
    def claim_host(request: Request, body: HostKey):
        with store.lock:
            me = store.profile(request)
            if not secrets.compare_digest(body.key.strip().encode(), store.key.encode()):
                fail(403, 'Incorrect host key. Check the server terminal.')
            me['role'] = 'host'
            store.save()
            return dict(me)

    @app.post('/api/host/leave')
    def leave_host(request: Request):
        with store.lock:
            me = store.profile(request, host=True)
            me['role'] = 'player'
            store.save()
            return dict(me)

    @app.post('/api/maps')
    async def add_map(request: Request, name: str = Form(...), image: UploadFile = File(...)):
        with store.lock: store.profile(request, host=True)
        name = clean(name, 80, 'Map name')
        url, width, height = await store.image(image, 25 * 1024 * 1024, 'map')
        with store.lock:
            store.profile(request, host=True)
            item = {'id': uid(), 'name': name, 'image': url, 'width': width, 'height': height, 'nodes': []}
            store.data['maps'][item['id']] = item
            store.data['sessions'][store.data['active_session']]['map_id'] = item['id']
            store.save()
            return item

    @app.post('/api/categories')
    def add_category(request: Request, body: CategoryInput):
        with store.lock:
            store.profile(request, host=True)
            name = clean(body.name, 48, 'Category name')
            if any(c['name'].casefold() == name.casefold() for c in store.data['categories']):
                fail(409, 'A category with that name already exists.')
            if body.icon not in ICONS or body.color not in PALETTE:
                fail(400, 'Choose one of the provided icons and colors.')
            item = {'id': uid(), 'name': name, 'icon': body.icon, 'color': body.color}
            store.data['categories'].append(item)
            store.save()
            return item

    def location_group_name(name, group_id=None):
        name = clean(name, 80, 'Location group name')
        if any(g['id'] != group_id and g['name'].casefold() == name.casefold()
               for g in store.data['location_groups'].values()):
            fail(409, 'A location group with that name already exists.')
        return name

    @app.post('/api/location-groups')
    def add_location_group(request: Request, body: LocationGroupInput):
        with store.lock:
            store.profile(request, host=True)
            group = {'id': uid(), 'name': location_group_name(body.name)}
            store.data['location_groups'][group['id']] = group
            store.save()
            return group

    @app.patch('/api/location-groups/{group_id}')
    def rename_location_group(request: Request, group_id: str, body: LocationGroupInput):
        with store.lock:
            store.profile(request, host=True)
            group = store.find('location_groups', group_id)
            group['name'] = location_group_name(body.name, group_id)
            store.save()
            return group

    @app.delete('/api/location-groups/{group_id}')
    def delete_location_group(request: Request, group_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('location_groups', group_id)
            for m in store.data['maps'].values():
                for n in m['nodes']:
                    if n.get('group_id') == group_id:
                        n['group_id'] = None
            del store.data['location_groups'][group_id]
            store.save()
            return {'ok': True}

    def node_fields(body, existing=None):
        category = next((c for c in store.data['categories'] if c['id'] == body.category), None)
        if not category: fail(400, 'Unknown category.')
        group_id = body.group_id if 'group_id' in body.model_fields_set else (existing or {}).get('group_id')
        if group_id is not None and group_id not in store.data['location_groups']:
            fail(400, 'Location group not found.')
        return {'title': clean(body.title, 100, 'Node title'), 'category': category['id'], 'x': body.x, 'y': body.y,
                'tabs': [{'title': clean(t.title, 60, 'Tab name'), 'text': t.text} for t in body.tabs],
                'hidden': body.hidden if body.hidden is not None else bool((existing or {}).get('hidden', False)),
                'group_id': group_id}

    @app.post('/api/maps/{map_id}/nodes')
    def add_node(request: Request, map_id: str, body: NodeInput):
        with store.lock:
            store.profile(request, host=True)
            item = store.find('maps', map_id)
            node = {'id': uid(), **node_fields(body)}
            item['nodes'].append(node)
            store.save()
            return node

    @app.put('/api/maps/{map_id}/nodes/{node_id}')
    def update_node(request: Request, map_id: str, node_id: str, body: NodeInput):
        with store.lock:
            store.profile(request, host=True)
            item = store.find('maps', map_id)
            node = next((n for n in item['nodes'] if n['id'] == node_id), None)
            if not node: fail(404, 'Node not found.')
            node.update(node_fields(body, node))
            store.save()
            return node

    @app.delete('/api/maps/{map_id}/nodes/{node_id}')
    def delete_node(request: Request, map_id: str, node_id: str):
        with store.lock:
            store.profile(request, host=True)
            item = store.find('maps', map_id)
            if not any(n['id'] == node_id for n in item['nodes']): fail(404, 'Node not found.')
            if any(s['map_id']==map_id and s['node_id']==node_id for s in store.data['sprites'].values()):
                fail(409, 'A sprite occupies or started travel from this location. Move or remove it first.')
            for move in store.data['movements'].values():
                if store.data['sprites'][move['sprite_id']]['map_id'] != map_id:
                    continue
                if move['destination_id']==node_id or any(node_id in (l['from_id'],l['to_id']) for l in move.get('legs', [])):
                    fail(409, 'This location is part of a queued journey. Finish or cancel the journey first.')
            for rid, route in list(store.data['routes'].items()):
                if route['map_id']==map_id and node_id in (route['a'], route['b']):
                    del store.data['routes'][rid]
            item['nodes'][:] = [n for n in item['nodes'] if n['id'] != node_id]
            for quest in store.data['quests'].values():
                if quest['map_id'] == map_id and quest['node_id'] == node_id:
                    quest['map_id'] = quest['node_id'] = None
            store.save()
            return {'ok': True}

    @app.post('/api/sessions')
    def add_session(request: Request, body: SessionInput):
        with store.lock:
            store.profile(request, host=True)
            if body.map_id: store.find('maps', body.map_id)
            session = {'id': uid(), 'name': clean(body.name, 80, 'Session name'), 'created_at': now(), 'map_id': body.map_id, 'messages': []}
            store.data['sessions'][session['id']] = session
            store.data['active_session'] = session['id']
            store.save()
            return session

    @app.patch('/api/sessions/{session_id}')
    def rename_session(request: Request, session_id: str, body: SessionRename):
        with store.lock:
            store.profile(request, host=True)
            session = store.find('sessions', session_id)
            session['name'] = clean(body.name, 80, 'Session name')
            store.save()
            return {k: v for k, v in session.items() if k != 'messages'}

    @app.post('/api/sessions/{session_id}/activate')
    def activate(request: Request, session_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('sessions', session_id)
            store.data['active_session'] = session_id
            store.save()
            return {'ok': True}

    @app.put('/api/sessions/{session_id}/map')
    def choose_map(request: Request, session_id: str, body: MapChoice):
        with store.lock:
            store.profile(request, host=True)
            session = store.find('sessions', session_id)
            if body.map_id: store.find('maps', body.map_id)
            session['map_id'] = body.map_id
            store.save()
            return {'ok': True}

    @app.post('/api/messages')
    def add_message(request: Request, body: MessageInput):
        with store.lock:
            me = store.profile(request)
            if body.session_id != store.data['active_session']:
                fail(409, 'The host switched sessions. Please send again in the current session.')
            session = store.find('sessions', body.session_id)
            msg = store.chat_message(me, body.text, body.sprite_id)
            session['messages'].append(msg)
            store.save()
            return msg

    def quest_fields(body, existing=None):
        if bool(body.map_id) != bool(body.node_id):
            fail(400, 'Choose a map location or leave both fields empty.')
        if body.map_id:
            item = store.find('maps', body.map_id)
            if not any(n['id'] == body.node_id for n in item['nodes']):
                fail(400, 'The linked location no longer exists.')
        assignees = list(dict.fromkeys(body.assignees))
        if any(a not in store.data['profiles'] for a in assignees):
            fail(400, 'An assigned player no longer exists.')
        values = {'title': clean(body.title, 100, 'Quest title'),
                  'description': body.description,
                  'all_players': body.all_players, 'assignees': assignees, 'group_ids': store.group_ids(body.group_ids),
                  'map_id': body.map_id, 'node_id': body.node_id, 'completed': body.completed}
        if existing and store.quest_summary(existing)['days_left'] == body.days_left:
            values['due_day'] = existing['due_day']
        else:
            values['due_day'] = store.data['campaign_day'] + body.days_left
        return values

    @app.post('/api/campaign/time')
    def change_campaign_time(request: Request, body: CampaignTimeInput):
        with store.lock:
            store.profile(request, host=True)
            next_day = store.data['campaign_day'] + body.delta
            if body.delta == 0:
                fail(400, 'Choose at least one day.')
            store.check_time(body.delta)
            completed = store.advance_active(body.delta) if body.delta > 0 else []
            store.data['campaign_day'] = next_day
            store.save()
            return {'campaign_day': next_day, 'delta': body.delta, 'completed': completed}

    @app.post('/api/maps/{map_id}/routes')
    def set_route(request: Request, map_id: str, body: RouteInput):
        with store.lock:
            store.profile(request, host=True)
            if body.a == body.b:
                fail(400, 'Choose two different locations.')
            store.node(map_id, body.a)
            store.node(map_id, body.b)
            route = next((r for r in store.data['routes'].values()
                          if r['map_id']==map_id and {r['a'],r['b']}=={body.a,body.b}), None)
            if route:
                route['days'] = body.days
            else:
                route = {'id': uid(), 'map_id': map_id, 'a': body.a, 'b': body.b, 'days': body.days}
                store.data['routes'][route['id']] = route
            store.save()
            return route

    @app.delete('/api/routes/{route_id}')
    def delete_route(request: Request, route_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('routes', route_id)
            del store.data['routes'][route_id]
            store.save()
            return {'ok': True}

    def parse_group_ids(value):
        if value is None:
            return None
        try:
            return json.loads(value)
        except (ValueError, TypeError):
            fail(400, 'Invalid sprite groups.')

    def unique_group_name(name, group_id=None):
        name = clean(name, 80, 'Group name')
        if any(g['name'].casefold() == name.casefold() and g['id'] != group_id
               for g in store.data['sprite_groups'].values()):
            fail(409, 'A sprite group with that name already exists.')
        return name

    @app.post('/api/sprite-groups')
    def add_sprite_group(request: Request, body: SpriteGroupInput):
        with store.lock:
            store.profile(request, host=True)
            group = {'id': uid(), 'name': unique_group_name(body.name)}
            store.data['sprite_groups'][group['id']] = group
            store.save()
            return group

    @app.patch('/api/sprite-groups/{group_id}')
    def rename_sprite_group(request: Request, group_id: str, body: SpriteGroupInput):
        with store.lock:
            store.profile(request, host=True)
            group = store.find('sprite_groups', group_id)
            group['name'] = unique_group_name(body.name, group_id)
            store.save()
            return group

    @app.delete('/api/sprite-groups/{group_id}')
    def delete_sprite_group(request: Request, group_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('sprite_groups', group_id)
            for sprite in store.data['sprites'].values():
                if group_id in sprite.get('group_ids', []):
                    sprite['group_ids'].remove(group_id)
            for quest in store.data['quests'].values():
                if group_id in quest.get('group_ids', []):
                    quest['group_ids'].remove(group_id)
            del store.data['sprite_groups'][group_id]
            store.save()
            return {'ok': True}

    @app.post('/api/sprites')
    async def add_sprite(request: Request, name: str = Form(...),
                         image: UploadFile = File(...),
                         public_description: str = Form('', max_length=12000),
                         private_notes: str = Form('', max_length=12000),
                         role: Literal['player','npc'] | None = Form(None),
                         map_id: str | None = Form(None), node_id: str | None = Form(None),
                         group_ids: str | None = Form(None), hidden: bool | None = Form(None)):
        name = clean(name, 80, 'Sprite name')
        groups = parse_group_ids(group_ids)

        def check_creation(me):
            if me['role'] != 'host' and (role is not None or map_id or node_id or group_ids is not None or hidden is not None):
                fail(403, 'Only the host can designate, place, group or hide sprites.')
            if group_ids is not None:
                store.group_ids(groups)
            if bool(map_id) != bool(node_id):
                fail(400, 'Select both a map and a location for placement.')
            if map_id and node_id:
                store.node(map_id, node_id)

        with store.lock:
            check_creation(store.profile(request))
        url, _, _ = await store.image(image, 5*1024*1024, 'sprite')
        with store.lock:
            me = store.profile(request)
            check_creation(me)
            sprite = {'id': uid(), 'name': name, 'role': role or 'player',
                      'map_id': map_id or None, 'node_id': node_id or None, 'image': url,
                      'owner_id': me['id'], 'public_description': public_description, 'hidden': bool(hidden),
                      'private_notes': private_notes, 'group_ids': store.group_ids(groups) if group_ids is not None else []}
            store.data['sprites'][sprite['id']] = sprite
            store.save()
            return store.sprite_summary(sprite, me)

    @app.put('/api/sprites/{sprite_id}')
    async def edit_sprite(request: Request, sprite_id: str, name: str = Form(...),
                          role: Literal['player','npc'] | None = Form(None),
                          map_id: str | None = Form(None), node_id: str | None = Form(None),
                          image: UploadFile | None = File(None),
                          public_description: str | None = Form(None, max_length=12000),
                          private_notes: str | None = Form(None, max_length=12000),
                          group_ids: str | None = Form(None), hidden: bool | None = Form(None)):
        name = clean(name, 80, 'Sprite name')
        groups = parse_group_ids(group_ids)
        form = await request.form()

        def check_edit(me, sprite):
            if not store.can_edit_sprite(sprite, me):
                fail(403, 'You can only edit sprites that you uploaded.')
            if me['role'] != 'host' and (role is not None or map_id or node_id or group_ids is not None or hidden is not None):
                fail(403, 'Only the host can designate, reposition, group or hide sprites.')
            if group_ids is not None:
                store.group_ids(groups)
            if map_id and not node_id:
                fail(400, 'Select a location for placement.')
            if node_id:
                target_map = map_id or sprite['map_id']
                if not target_map:
                    fail(400, 'Select a map for placement.')
                if sprite['map_id'] and target_map != sprite['map_id']:
                    fail(400, 'Reposition the sprite within its current map.')
                store.node(target_map, node_id)
                if store.active_move(sprite_id):
                    fail(409, 'Cancel or finish the journey before repositioning this sprite.')
                move = store.movement_for(sprite_id)
                if move and len(store.movement_ids(move))>1 and sprite['node_id']!=node_id:
                    fail(409, 'Cancel the queued group journey before repositioning one member.')

        with store.lock:
            me = store.profile(request)
            check_edit(me, store.find('sprites', sprite_id))
        url = None
        if image and image.filename:
            url, _, _ = await store.image(image, 5*1024*1024, 'sprite')
        with store.lock:
            me = store.profile(request)
            sprite = store.find('sprites', sprite_id)
            check_edit(me, sprite)
            if node_id:
                sprite['map_id'] = map_id or sprite['map_id']
                sprite['node_id'] = node_id
            sprite['name'] = name
            if role is not None:
                sprite['role'] = role
            if hidden is not None:
                sprite['hidden'] = hidden
            if group_ids is not None:
                sprite['group_ids'] = store.group_ids(groups)
            if 'public_description' in form:
                sprite['public_description'] = public_description or ''
            if 'private_notes' in form:
                sprite['private_notes'] = private_notes or ''
            if url:
                sprite['image'] = url
            store.save()
            return store.sprite_summary(sprite, me)

    @app.delete('/api/sprites/{sprite_id}')
    def delete_sprite(request: Request, sprite_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('sprites', sprite_id)
            move = store.movement_for(sprite_id)
            if move:
                remaining = [sid for sid in store.movement_ids(move) if sid != sprite_id]
                if remaining:
                    move.update(sprite_id=remaining[0], sprite_ids=remaining)
                else:
                    del store.data['movements'][move['id']]
            del store.data['sprites'][sprite_id]
            store.save()
            return {'ok': True}

    @app.get('/api/sprites/{sprite_id}/path')
    def preview_path(request: Request, sprite_id: str, destination_id: str):
        with store.lock:
            store.profile(request, host=True)
            sprite = store.find('sprites', sprite_id)
            return store.move_plan(sprite, destination_id)

    @app.post('/api/sprites/{sprite_id}/move-now')
    def move_now(request: Request, sprite_id: str, body: MoveInput):
        with store.lock:
            store.profile(request, host=True)
            return store.move_sprites_now([sprite_id], body)

    @app.post('/api/sprites/{sprite_id}/queue')
    def queue_move(request: Request, sprite_id: str, body: MoveInput):
        with store.lock:
            store.profile(request, host=True)
            return store.enqueue_sprites([sprite_id], body)

    @app.post('/api/travel/plan')
    def group_plan(request: Request, body: GroupMoveInput):
        with store.lock:
            store.profile(request, host=True)
            return store.group_move_plan(body.sprite_ids, body.destination_id)

    @app.post('/api/travel/move-now')
    def group_move_now(request: Request, body: GroupMoveInput):
        with store.lock:
            store.profile(request, host=True)
            return store.move_sprites_now(body.sprite_ids, body)

    @app.post('/api/travel/queue')
    def group_queue_move(request: Request, body: GroupMoveInput):
        with store.lock:
            store.profile(request, host=True)
            return store.enqueue_sprites(body.sprite_ids, body)

    @app.get('/api/travel/queue')
    def get_queue(request: Request):
        with store.lock:
            store.profile(request, host=True)
            return [store.movement_summary(m) for m in store.data['movements'].values()]

    @app.post('/api/travel/execute')
    def execute_queue(request: Request):
        with store.lock:
            store.profile(request, host=True)
            result = store.execute_queue()
            store.save()
            return result

    @app.delete('/api/travel/queue/{movement_id}')
    def cancel_movement(request: Request, movement_id: str):
        with store.lock:
            store.profile(request, host=True)
            move = store.find('movements', movement_id)
            sprites = store.movement_members(move)
            if move['status'] == 'in_progress':
                _, _, last_node = store.movement_position(sprites[0], move)
                for sprite in sprites:
                    sprite['node_id'] = last_node
            del store.data['movements'][movement_id]
            store.save()
            return {'ok': True, 'node_id': sprites[0]['node_id']}

    @app.post('/api/quests')
    def add_quest(request: Request, body: QuestInput):
        with store.lock:
            store.profile(request, host=True)
            if body.days_left < 0: fail(400, 'A new quest cannot start overdue.')
            quest = {'id': uid(), 'created_at': now(), 'messages': [], **quest_fields(body)}
            store.data['quests'][quest['id']] = quest
            store.save()
            return store.quest_summary(quest)

    @app.put('/api/quests/{quest_id}')
    def update_quest(request: Request, quest_id: str, body: QuestInput):
        with store.lock:
            store.profile(request, host=True)
            quest = store.find('quests', quest_id)
            quest.update(quest_fields(body, quest))
            store.save()
            return store.quest_summary(quest)

    @app.delete('/api/quests/{quest_id}')
    def delete_quest(request: Request, quest_id: str):
        with store.lock:
            store.profile(request, host=True)
            store.find('quests', quest_id)
            del store.data['quests'][quest_id]
            store.save()
            return {'ok': True}

    @app.get('/api/quests/{quest_id}/messages')
    def quest_messages(request: Request, quest_id: str):
        with store.lock:
            me = store.profile(request)
            quest = store.quest_for(quest_id, me)
            return json.loads(json.dumps(quest['messages']))

    @app.post('/api/quests/{quest_id}/messages')
    def add_quest_message(request: Request, quest_id: str, body: QuestMessageInput):
        with store.lock:
            me = store.profile(request)
            quest = store.quest_for(quest_id, me)
            message = store.chat_message(me, body.text, body.sprite_id)
            quest['messages'].append(message)
            store.save()
            return message

    return app


app = create_app()

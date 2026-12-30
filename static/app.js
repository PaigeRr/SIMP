'use strict';
const $ = id => document.getElementById(id);
const modal = $('modal');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clone = v => JSON.parse(JSON.stringify(v));
const ICONS = ['●','◆','✦','▲','⌂','✿','!','★','⚑','✚','☾','♜'];
const COLORS = ['#d7ad62','#8bbb99','#d78985','#a5b6d9','#c4a5db','#84c4cb','#dfa77e'];
let state = null, editMode = false, moveDraft = null, modalType = '', currentMapId = null;
let viewport = {zoom:1, panX:0, panY:0, w:0, h:0, left:0, top:0};
let showNodeLabels = true;
try { showNodeLabels = localStorage.getItem('simp-map-node-labels') !== 'off'; } catch {}
let hiddenCategories=new Set(), categoryFilterSignature='';
try { const stored=JSON.parse(localStorage.getItem('simp-map-hidden-categories')||'[]'); if(Array.isArray(stored))hiddenCategories=new Set(stored.filter(id=>typeof id==='string')); } catch {}
const categoryVisible=n=>!hiddenCategories.has(n.category);
const hiddenEye=(label='Hidden from players')=>'<span class="hidden-eye" role="img" title="'+esc(label)+'" aria-label="'+esc(label)+'">𓁹</span>';
let readNode = null, tabIndex = 0, draft = null, draftMap = null, newCategory = null, newLocationGroup = null;
let lastChatSession = null, lastMessageSignature = '', refreshing = false, toastTimer;
let senderProfileId=null, senderSignature='';
let routeMode=false, routeFrom=null, travelSelection=null, pathEpoch=0;
let spriteModalId=null, spriteReadTab='public', spriteReadSignature='', spriteReadSearch=null;
let searchQuery='', searchResults=[], searchTotal=0, searchNext=null, searchRevision=null, searchEpoch=0, searchVisitEpoch=0, searchTimer, searchNavigating=false;
let questSearchJump=null;
const routesFor=mapId=>(state?.routes||[]).filter(r=>r.map_id===mapId);
const spritesFor=mapId=>(state?.sprites||[]).filter(s=>mapId&&s.map_id===mapId&&s.placed!==false);
const spriteById=id=>(state?.sprites||[]).find(s=>s.id===id);
const queueItems=()=>state?.movement_queue||[];
const spriteGroups=()=>state?.sprite_groups||[];
const locationGroups=()=>state?.location_groups||[];
const locationGroupName=id=>locationGroups().find(g=>g.id===id)?.name||'';
function groupedNodes(nodes){
  const groups=new Map();
  for(const n of nodes){
    const name=locationGroupName(n.group_id), id=name?n.group_id:null;
    if(!groups.has(id))groups.set(id,{id,name:name||'Ungrouped',nodes:[]});
    groups.get(id).nodes.push(n);
  }
  return [...groups.values()].sort((a,b)=>Number(!a.id)-Number(!b.id)||a.name.localeCompare(b.name))
    .map(g=>({...g,nodes:g.nodes.sort((a,b)=>a.title.localeCompare(b.title))}));
}
function locationOptions(maps,selected='',withMap=true,exclude=null){
  return maps.map(m=>groupedNodes(m.nodes.filter(n=>n.id!==exclude)).map(g=>{
    const label=withMap?m.name+' · '+g.name:g.name;
    return '<optgroup label="'+esc(label)+'">'+g.nodes.map(n=>{
      const value=withMap?m.id+':'+n.id:n.id;
      return '<option value="'+esc(value)+'" '+(selected===value?'selected':'')+'>'+esc(n.title)+'</option>';
    }).join('')+'</optgroup>';
  }).join('')).join('');
}
const selectedTravelIds=(selection=travelSelection)=>Array.isArray(selection)?selection:selection?[selection]:[];
const membersOf=groupId=>(state?.sprites||[]).filter(s=>(s.group_ids||[]).includes(groupId));
const groupNames=s=>spriteGroups().filter(g=>(s.group_ids||[]).includes(g.id)).map(g=>g.name);
const assignedIds=q=>q.assigned_profile_ids||q.assignees||[];

const mapById=id=>(state?.maps||[]).find(m=>m.id===id)||(state?.quest_maps||[]).find(m=>m.id===id);
const nodeById=(mapId,id)=>mapById(mapId)?.nodes.find(n=>n.id===id);
const nodeName=(mapId,id)=>nodeById(mapId,id)?.title||'Unknown location';
const spritesAt=(mapId,nodeId)=>spritesFor(mapId).filter(s=>!s.in_transit&&s.node_id===nodeId);
const daysText=n=>n+' day'+(n===1?'':'s');
let sideTab='chat', selectedQuestId=null, questTab='details', questPreview=false;
let dayNoticeTimer;
let questChatEpoch=0, questChatSignature='', questChatLoadedId=null;
const quests=()=>state?.quests||[];
const selectedQuest=()=>quests().find(q=>q.id===selectedQuestId);
const questMap=q=>q?.map_id?(state?.maps||[]).find(m=>m.id===q.map_id)||(state?.quest_maps||[]).find(m=>m.id===q.map_id):null;
const questNode=q=>questMap(q)?.nodes.find(n=>n.id===q?.node_id);
const questFocus=()=>sideTab==='quests'&&questPreview?selectedQuest():null;
const displayMap=()=>{const q=questFocus();return q&&questNode(q)?questMap(q):activeMap();};
const session = () => state?.sessions?.find(s => s.id === state.active_session);
const activeMap = () => state?.maps?.find(m => m.id === session()?.map_id);
const host = () => state?.me?.role === 'host';
const ownsSprite=s=>!!state?.me&&s?.owner_id===state.me.id;
const canEditSprite=s=>!!s&&(host()||ownsSprite(s));
const isPlaced=s=>!!s?.map_id&&s.placed!==false;
const spriteOwner=s=>s.owner_name||(s.owner_id?profile(s.owner_id).name:'Host-managed');
const spriteLocation=s=>!host()&&s.map_hidden?'Hidden by host':!isPlaced(s)?'Awaiting host placement':s.in_transit?'In transit':!mapById(s.map_id)?'On another map':nodeName(s.map_id,s.node_id);

const category = id => state?.categories?.find(c=>c.id===id) || {name:'Location', icon:'●', color:'#d7ad62'};
const profile = id => state?.profiles?.find(p=>p.id===id) || {name:'Unknown player',role:'player',avatar:''};
function toast(text) { $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('toast').classList.remove('show'),3300); }
function online(ok) { $('connection').hidden=ok; }
async function api(url, method='GET', body) {
  const opts={method,credentials:'same-origin',cache:'no-store'};
  if (body instanceof FormData) opts.body=body;
  else if (body!==undefined) { opts.headers={'Content-Type':'application/json'}; opts.body=JSON.stringify(body); }
  const response=await fetch('/api'+url,opts);
  let data; try { data=await response.json(); } catch { data={detail:'The server did not return valid data.'}; }
  if(!response.ok) {
    const detail=typeof data.detail==='string'?data.detail:(data.detail?.map?.(x=>x.msg).join(', ') || 'Request failed.');
    const error = new Error(detail); error.status=response.status; throw error;
  }
  return data;
}
async function refresh(force=false) {
  if(refreshing && !force) return;
  if(!force) refreshing=true;
  try {
    const next=await api('/state');
    online(true);
    if(state && next.revision < state.revision) return;
    if(!force && state && next.revision===state.revision && next.me?.id===state.me?.id &&
      JSON.stringify((next.quests||[]).map(q=>q.days_left))===JSON.stringify(quests().map(q=>q.days_left))) return;
    const previousRevision=state?.revision, oldSession=state?.active_session, oldMap=activeMap()?.id, oldDay=state?.me?.id===next.me?.id?state?.campaign_day:null;
    const identityChanged=state?.me?.id!==next.me?.id||state?.me?.role!==next.me?.role;
    state=next;
    if(identityChanged){
      searchResults=[];searchQuery='';searchEpoch++;searchVisitEpoch++;
      if(['sprites','sprite-edit','sprite-read','sprite-groups','sprite-group-rename','node-read','global-search','location-groups','location-group-rename'].includes(modalType)){closeModal();$('modal-content').innerHTML='';}
    }
    trackCampaignDay(oldDay);
    if(selectedQuestId&&!selectedQuest()){
      selectedQuestId=null;questPreview=false;questTab='details';resetQuestChat();
      if(modalType==='node-read'&&!readNode?.search&&!state.maps?.some(m=>m.id===readNode?.map))closeModal();
    }
    if(oldSession!==state.active_session || oldMap!==activeMap()?.id || !host()) {
      editMode=false; moveDraft=null;routeMode=false;routeFrom=null;travelSelection=null;
    }
    if(travelSelection){
      const selected=selectedTravelIds().map(spriteById), first=selected[0];
      if(!first||selected.some(s=>!s||s.in_transit||s.map_id!==first.map_id||s.node_id!==first.node_id))travelSelection=null;
    }
    render();
    if(modalType==='movement-queue'){if(host())renderQueue();else closeModal();}
    if(!host()&&['route-edit','move-sprite','session-rename','node-edit','quest-edit','sprite-groups','sprite-group-rename','location-groups','location-group-rename'].includes(modalType)){closeModal();$('modal-content').innerHTML='';}
    if(modalType==='sprites'&&modal.open){if(state.me)renderSpriteManager();else closeModal();}
    if(modalType==='sprite-read'&&modal.open){
      if(spriteReadSearch)refreshSearchedSprite();
      else{
        const latest=spriteById(spriteModalId);
        if(!latest){closeModal();$('modal-content').innerHTML='';}
        else if(spriteReadSignature!==JSON.stringify(latest))renderSpriteDetails(latest);
      }
    }
    if(modalType==='sprite-edit'&&modal.open&&(!state.me||(spriteModalId&&!canEditSprite(spriteById(spriteModalId))))){closeModal();$('modal-content').innerHTML='';}
    if(questChatOpen())pollQuestChat();
    if(!state.me && !modal.open) openProfile(true);
    if(modalType==='node-read' && readNode) {
      if(readNode.search)refreshSearchedNode();
      else{
        const latest=displayMap()?.id===readNode.map?displayMap()?.nodes.find(n=>n.id===readNode.id):null;
        if(!latest){closeModal();$('modal-content').innerHTML='';}
        else if(readNode.signature!==JSON.stringify([latest,spritesAt(readNode.map,latest.id),spriteGroups(),locationGroups()])){tabIndex=Math.min(tabIndex,latest.tabs.length-1);renderRead(latest);}
      }
    }
    if(modalType==='global-search'&&state.revision!==previousRevision&&!searchNavigating&&$('global-search-input')?.value.trim())loadGlobalSearch(false,true);
  } catch(e) { online(false); if(force) toast(e.message); }
  finally { if(!force) refreshing=false; }
}
function avatar(p) {
  return '<span class="avatar">'+(p.avatar?'<img src="'+esc(p.avatar)+'" alt="">':esc(p.name.trim().split(/\s+/).map(s=>s[0]).slice(0,2).join('').toUpperCase()))+'</span>';
}
function render() {
  const canHost=host();
  document.body.classList.toggle('is-host',canHost);
  $('sessions-section').hidden=!canHost;
  $('top-session').hidden=!canHost;
  $('session-title').textContent=canHost?(session()?.name || 'Campaign room'):'';
  $('profile-btn').innerHTML=state.me?avatar(state.me)+'<span>'+esc(state.me.name)+'</span>':'Create profile';
  $('global-search-btn').disabled=!state.me;
  $('profile-btn').style.display='flex'; $('profile-btn').style.alignItems='center'; $('profile-btn').style.gap='7px';
  $('host-btn').textContent=host()?'♜  Host mode enabled':'♜  Host access';
  $('role-description').textContent=host()?'You manage maps, locations, quests and sessions.':'Join as host to edit the campaign.';
  renderSidebar(); renderMap(); renderChatSenders(); renderChat(); renderParty(); renderQuestPanel();
}
function renderSidebar() {
  const s=session(), m=activeMap(), canHost=host(), sessions=$('sessions'), maps=$('map-list');
  const sessionScroll=sessions.scrollTop, mapScroll=maps.scrollTop;
  sessions.innerHTML=canHost?((state.sessions||[]).map(item=>'<div class="session-row"><button class="nav-item '+(item.id===s?.id?'active':'')+'" data-session="'+esc(item.id)+'" title="'+esc(item.name)+'" '+(!canHost||item.id===s?.id?'disabled':'')+'><span class="nav-icon">◷</span><span class="nav-label">'+esc(item.name)+'</span>'+(item.id===s?.id?'<small>Live</small>':'')+'</button>'+(canHost?'<button class="icon-btn session-edit" type="button" data-rename-session="'+esc(item.id)+'" title="Rename '+esc(item.name)+'" aria-label="Rename '+esc(item.name)+'">✎</button>':'')+'</div>').join('') || '<div class="empty-list">No active session.</div>') : '';
  maps.innerHTML=(state.maps||[]).map(item=>'<button class="nav-item '+(item.id===m?.id?'active':'')+'" data-map="'+esc(item.id)+'" title="'+esc(item.name)+'" '+(!canHost||item.id===m?.id?'disabled':'')+'><img class="map-thumb" src="'+esc(item.image)+'" alt=""><span class="nav-label">'+esc(item.name)+'</span></button>').join('') || '<div class="empty-list">Your uploaded maps will appear here.</div>';
  sessions.scrollTop=sessionScroll;maps.scrollTop=mapScroll;
  $('queue-count').textContent=queueItems().length;
  $('sprite-tools').hidden=!state.me;
  $('sprite-tools-heading').textContent=canHost?'Travel':'Sprites';
  $('manage-sprites-label').textContent=canHost?'Manage sprites':'My sprites';
  $('manage-sprites').disabled=!state.me;
  renderNodes();
}
function renderNodes() {
  const m=displayMap(), q=$('search').value.trim().toLowerCase(), box=$('nodes');
  const nodes=m?.nodes||[], oldScroll=box.scrollTop;
  $('node-count').textContent=nodes.length;
  const filtered=nodes.filter(n=>(n.title+' '+category(n.category).name+' '+locationGroupName(n.group_id)).toLowerCase().includes(q));
  const grouped=groupedNodes(filtered), hasGroups=nodes.some(n=>locationGroupName(n.group_id));
  const row=n=>{
    const c=category(n.category);
    return '<button class="nav-item" data-node="'+esc(n.id)+'" title="'+esc(n.title+' · '+c.name)+'"><span class="node-icon" style="color:'+esc(c.color)+'">'+esc(c.icon)+'</span><span class="node-text"><strong>'+esc(n.title)+'</strong><small>'+esc(c.name)+'</small></span>'+(host()&&n.hidden?hiddenEye():'')+'</button>';
  };
  box.innerHTML=grouped.map(g=>hasGroups?'<section class="location-group-list"><h3>'+esc(g.name)+'</h3>'+g.nodes.map(row).join('')+'</section>':g.nodes.map(row).join('')).join('') || '<div class="empty-list">'+(q?'No matching locations.':m?'No locations yet.':'Select a map to see its locations.')+'</div>';
  box.scrollTop=oldScroll;
}
function updateNodeLabels(){
  $('map-viewport').classList.toggle('hide-node-labels',!showNodeLabels);
  const button=$('toggle-node-labels');
  button.textContent=showNodeLabels?'Names: On':'Names: Off';
  button.setAttribute('aria-pressed',String(showNodeLabels));
}
function toggleNodeLabels(){
  showNodeLabels=!showNodeLabels;
  try { localStorage.setItem('simp-map-node-labels',showNodeLabels?'on':'off'); } catch {}
  updateNodeLabels();
}
function setCategoryMenu(open){
  $('category-menu').hidden=!open;
  $('toggle-categories').setAttribute('aria-expanded',String(open));
}
function renderCategoryFilter(map){
  $('category-visibility').hidden=!map;
  if(!map)setCategoryMenu(false);
  const categories=state?.categories||[], count=categories.filter(c=>hiddenCategories.has(c.id)).length;
  $('toggle-categories').textContent=count?'Visibility ('+count+' hidden) ▾':'Visibility ▾';
  $('toggle-categories').classList.toggle('filtered',count>0);
  const signature=JSON.stringify(categories);
  if(signature!==categoryFilterSignature){
    $('category-checks').innerHTML=categories.map(c=>'<label class="check-line"><input type="checkbox" data-filter-category="'+esc(c.id)+'" '+(!hiddenCategories.has(c.id)?'checked':'')+'><span style="color:'+esc(c.color)+'">'+esc(c.icon)+'</span><span>'+esc(c.name)+'</span></label>').join('')||'<span class="subtle">No categories yet.</span>';
    categoryFilterSignature=signature;
    $('category-checks').querySelectorAll('[data-filter-category]').forEach(input=>input.onchange=()=>{
      if(input.checked)hiddenCategories.delete(input.dataset.filterCategory);else hiddenCategories.add(input.dataset.filterCategory);
      saveCategoryFilter();
    });
  }
  $('category-checks').querySelectorAll('[data-filter-category]').forEach(input=>input.checked=!hiddenCategories.has(input.dataset.filterCategory));
  $('show-all-categories').disabled=!count;
  $('hide-all-categories').disabled=count===categories.length;
}
function saveCategoryFilter(){
  try{localStorage.setItem('simp-map-hidden-categories',JSON.stringify([...hiddenCategories]));}catch{}
  renderMap();
}
function renderMap() {
  const m=displayMap(), focus=questFocus(), preview=!!m&&m.id!==activeMap()?.id;
  $('return-map').hidden=!preview;
  $('map-title').textContent=m?.name||'Map Title Placeholder';
  $('map-meta').textContent=m?m.nodes.length+' location'+(m.nodes.length===1?'':'s')+' · '+m.width+' × '+m.height+' px'+(preview?' · Quest preview':''):'A shared map for your campaign';
  $('empty-map').hidden=!!m;
  $('empty-note').textContent=host()?'Use the + next to Maps to upload your first map.':'Once the host uploads a map, it will appear here for everyone.';
  $('map-viewport').hidden=!m;
  $('toggle-node-labels').hidden=!m;
  updateNodeLabels();
  renderCategoryFilter(m);
  $('route-mode').hidden=!editMode||preview||!host();
  $('route-mode').classList.toggle('active',routeMode);
  $('route-mode').textContent=routeMode?'✓ Finish routes':'↔ Connect routes';
  $('cancel-travel').hidden=!travelSelection;
  $('edit-mode').disabled=!m||preview; $('edit-mode').classList.toggle('active',editMode);
  $('edit-mode').textContent=editMode?'✓  Finish editing':'✎  Edit nodes';
  $('map-viewport').classList.toggle('editing',editMode||!!travelSelection);
  $('map-viewport').classList.toggle('route-editing',routeMode);
  $('edit-hint').hidden=!editMode&&!travelSelection;
  $('edit-hint').textContent=travelSelection?'Choose a destination for '+(selectedTravelIds().length>1?selectedTravelIds().length+' sprites':spriteById(selectedTravelIds()[0])?.name||'the sprite'):routeMode?(routeFrom?'Choose a second location for the route.':'Select the first location to connect.') : moveDraft?(moveDraft.saving?'Saving pin position…':'Click a new position on the map, or finish editing to cancel.'):'Click the map to add a location · Click a marker to edit';
  $('map-footer-note').textContent=preview?'Quest location preview · Only your view has changed.':focus&&questNode(focus)?(categoryVisible(questNode(focus))?'Quest location highlighted.':'Quest location hidden by your category filter.'):editMode?'Editing mode · Changes are visible to everyone.':'Select a location to explore its details.';
  if(!m){currentMapId=null;return;}
  if(currentMapId!==m.id){
    currentMapId=m.id; viewport.zoom=1;viewport.panX=0;viewport.panY=0; $('map-image').src=m.image; $('map-image').alt=m.name;
  }
  $('markers').innerHTML=m.nodes.filter(categoryVisible).map(n=>{
    const c=category(n.category);
    return '<button type="button" class="marker '+(focus?.node_id===n.id&&focus?.map_id===m.id?'quest-highlight ':'')+(routeMode&&routeFrom===n.id?'route-source':'')+'" data-marker="'+esc(n.id)+'" style="left:'+(n.x*100)+'%;top:'+(n.y*100)+'%;--marker-color:'+esc(c.color)+'" title="'+esc(n.title+' · '+c.name)+'" aria-label="'+esc(n.title+' · '+c.name)+'"><span class="marker-dot">'+esc(c.icon)+'</span><span class="marker-label">'+esc(n.title)+'</span>'+(host()&&n.hidden?hiddenEye():'')+'</button>';
  }).join('');
  renderTravelMap(m);
  layoutMap();
}
function renderTravelMap(m){
  const routes=routesFor(m.id).map(r=>({r,a:nodeById(m.id,r.a),b:nodeById(m.id,r.b)})).filter(x=>x.a&&x.b&&categoryVisible(x.a)&&categoryVisible(x.b));
  $('route-layer').innerHTML=routes.map(({a,b})=>'<line class="route-line" x1="'+a.x*1000+'" y1="'+a.y*1000+'" x2="'+b.x*1000+'" y2="'+b.y*1000+'" vector-effect="non-scaling-stroke"></line>').join('');
  $('route-labels').innerHTML=editMode&&host()?routes.map(({r,a,b})=>'<button type="button" class="route-duration" data-route="'+esc(r.id)+'" style="left:'+((a.x+b.x)*50)+'%;top:'+((a.y+b.y)*50)+'%" title="'+esc(a.title+' ↔ '+b.title+' · '+daysText(r.days))+'">'+esc(daysText(r.days))+'</button>').join(''):'';
  const grouped=new Map();
  spritesFor(m.id).forEach(s=>{
    const key=s.in_transit?'travel:'+s.x.toFixed(5)+':'+s.y.toFixed(5):'node:'+s.node_id;
    if(!grouped.has(key))grouped.set(key,[]);
    grouped.get(key).push(s);
  });
  $('sprite-layer').innerHTML=[...grouped.values()].map(group=>{
    const s=group[0];
    return '<div class="sprite-group '+(s.in_transit?'travelling':'')+'" style="left:'+s.x*100+'%;top:'+s.y*100+'%">'+group.map(x=>'<button type="button" data-sprite="'+esc(x.id)+'" class="map-sprite '+(selectedTravelIds().includes(x.id)?'selected':'')+'" aria-label="'+esc(x.name+' · '+(x.in_transit?'Traveling':nodeName(x.map_id,x.node_id)))+'" title="'+esc(x.name)+'"><img src="'+esc(x.image)+'" alt="" draggable="false"><span class="sprite-type-dot '+(x.role==='npc'?'npc':'')+'"></span><span class="sprite-name">'+esc(x.name)+'</span>'+(host()&&(x.hidden||x.map_hidden)?hiddenEye():'')+'</button>').join('')+'</div>';
  }).join('');
}
function layoutMap() {
  const m=displayMap(), view=$('map-viewport'); if(!m||view.hidden) return;
  const vw=view.clientWidth,vh=view.clientHeight; if(!vw||!vh)return;
  const fit=Math.min(vw/m.width, vh/m.height);
  viewport.w=m.width*fit*viewport.zoom; viewport.h=m.height*fit*viewport.zoom;
  const maxX=(vw+viewport.w)/2-40, maxY=(vh+viewport.h)/2-40;
  viewport.panX=Math.max(-Math.max(0,maxX),Math.min(Math.max(0,maxX),viewport.panX));
  viewport.panY=Math.max(-Math.max(0,maxY),Math.min(Math.max(0,maxY),viewport.panY));
  viewport.left=(vw-viewport.w)/2+viewport.panX; viewport.top=(vh-viewport.h)/2+viewport.panY;
  Object.assign($('map-layer').style,{width:viewport.w+'px',height:viewport.h+'px',left:viewport.left+'px',top:viewport.top+'px'});
  $('zoom-label').textContent=Math.round(viewport.zoom*100)+'%';
}
function zoom(factor) { viewport.zoom=Math.max(.5,Math.min(5,viewport.zoom*factor)); layoutMap(); }
function chatGroups(box){return Array.from(box.querySelectorAll('[data-chat-session]'));}
function chatGroupTop(box,group){return group.getBoundingClientRect().top-box.getBoundingClientRect().top+box.scrollTop;}
function jumpToActiveChat(){
  const box=$('messages'),group=chatGroups(box).find(g=>g.dataset.chatSession===state?.active_session);
  if(group&&box.clientHeight)box.scrollTop=Math.max(0,chatGroupTop(box,group)+group.offsetHeight-box.clientHeight+10);
}
function chatSprites(){
  if(!state?.me)return [];
  return (state.sprites||[]).filter(s=>ownsSprite(s)||(host()&&!s.owner_id))
    .sort((a,b)=>a.name.localeCompare(b.name));
}
function renderChatSenders(){
  const me=state?.me, id=me?.id||null, sprites=chatSprites();
  const signature=JSON.stringify([id,me?.name,sprites.map(s=>[s.id,s.name])]);
  if(signature!==senderSignature){
    const options='<option value="">'+esc(me?.name||'Your username')+' (you)</option>'+
      sprites.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+' (sprite)</option>').join('');
    for(const key of ['chat-sender','quest-chat-sender']){
      const input=$(key), previous=senderProfileId===id?input.value:'';
      input.innerHTML=options;
      input.value=sprites.some(s=>s.id===previous)?previous:'';
    }
    senderProfileId=id;senderSignature=signature;
  }
  $('chat-sender').disabled=!me||!session();
  $('quest-chat-sender').disabled=!me;
}
function renderChat() {
  const s=session(), box=$('messages'), sessions=state.sessions||[];
  const history=Object.fromEntries((state.session_history||[]).map(item=>[item.id,item.messages]));
  if(s&&!Object.hasOwn(history,s.id))history[s.id]=state.messages||[];
  $('chat-session').textContent=s?'Active: '+s.name:'Current session';
  $('chat-input').disabled=!state.me||!s; $('chat-form').querySelector('button').disabled=!state.me||!s;
  $('jump-active-chat').disabled=!s;
  const sig=JSON.stringify([sessions.map(item=>[item.id,item.name]),history,state.profiles,s?.id]);
  if(sig===lastMessageSignature&&lastChatSession===s?.id)return;
  const changed=lastChatSession!==s?.id, groups=chatGroups(box), oldScroll=box.scrollTop;
  const oldActive=groups.find(g=>g.dataset.chatSession===lastChatSession);
  const following=box.clientHeight>0&&(box.scrollHeight<=box.clientHeight+1||
    !!oldActive&&Math.abs(chatGroupTop(box,oldActive)+oldActive.offsetHeight-(oldScroll+box.clientHeight))<85);
  const anchor=groups.find(g=>chatGroupTop(box,g)+g.offsetHeight>oldScroll);
  const anchorOffset=anchor?oldScroll-chatGroupTop(box,anchor):0;
  lastMessageSignature=sig;lastChatSession=s?.id;
  box.innerHTML=sessions.map(item=>{
    const active=item.id===s?.id, messages=history[item.id]||[];
    return '<section class="session-chat-group '+(active?'active':'')+'" data-chat-session="'+esc(item.id)+'"><div class="session-divider"><strong>'+esc(item.name)+'</strong><span class="session-status">'+(active?'Live':'History')+'</span></div>'+(messageMarkup(messages)||'<div class="session-empty">No messages yet.</div>')+'</section>';
  }).join('')||'<div class="chat-empty"><span class="chat-icon">◈</span>No sessions yet.</div>';
  if(changed||following){jumpToActiveChat();}
  else if(anchor){
    const replacement=chatGroups(box).find(g=>g.dataset.chatSession===anchor.dataset.chatSession);
    box.scrollTop=replacement?chatGroupTop(box,replacement)+anchorOffset:oldScroll;
  }else box.scrollTop=oldScroll;
}
function messageMarkup(msgs){
  return msgs.map(m=>{
    const p=profile(m.profile_id), date=new Date(m.created_at), asSprite=!!m.sprite_id;
    const speaker=asSprite?{name:m.sprite_name||'Sprite',avatar:m.sprite_image||''}:p;
    return '<div class="message'+(asSprite?' sprite-chat-message':'')+'" data-message-id="'+esc(m.id)+'">'+avatar(speaker)+'<div class="message-body"><div class="message-name"><span>'+esc(speaker.name)+'</span>'+(asSprite?'<span class="message-via" title="Sent by '+esc(p.name)+'">via '+esc(p.name)+'</span>':'')+(p.role==='host'?'<span class="host-tag">HOST</span>':'')+'<time class="msg-time" title="'+esc(date.toLocaleString())+'">'+esc(date.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}))+'</time></div><div class="message-text">'+esc(m.text)+'</div></div></div>';
  }).join('');
}
function jumpToMessage(box,id){
  const target=[...box.querySelectorAll('[data-message-id]')].find(el=>el.dataset.messageId===id);
  if(!target)return false;
  box.scrollTop=Math.max(0,box.scrollTop+target.getBoundingClientRect().top-box.getBoundingClientRect().top-Math.max(0,(box.clientHeight-target.offsetHeight)/2));
  target.classList.add('search-hit-message');
  setTimeout(()=>target.classList.remove('search-hit-message'),4500);
  return true;
}
function applyQuestSearchJump(){
  if(!questSearchJump||questSearchJump.questId!==selectedQuestId)return;
  const hit=questSearchJump;questSearchJump=null;
  if(!jumpToMessage($('quest-messages'),hit.messageId))toast('That message is no longer available.');
}
function openGlobalSearch(){
  if(!state?.me)return;
  searchVisitEpoch++;searchEpoch++;searchNavigating=false;
  clearTimeout(searchTimer);
  searchResults=[];searchTotal=0;searchNext=null;
  showModal('global-search',header('Search campaign')+
    '<div class="field"><label class="sr-only" for="global-search-input">Search the entire campaign</label><div class="line"><input id="global-search-input" type="search" maxlength="120" placeholder="Search locations, sprites, quests, chat…" value="'+esc(searchQuery)+'"><button type="button" class="btn primary" id="run-global-search">Search</button></div></div>'+
    '<div class="subtle" id="global-search-status" role="status" aria-live="polite">Enter a word or phrase.</div><div id="global-search-results" class="global-search-results"></div><button type="button" class="btn quiet" id="more-search-results" hidden>Load more results</button>');
  wireClose();
  const input=$('global-search-input');
  input.oninput=()=>{
    searchQuery=input.value;searchEpoch++;searchVisitEpoch++;searchNavigating=false;clearTimeout(searchTimer);
    searchResults=[];searchNext=null;$('global-search-results').innerHTML='';$('more-search-results').hidden=true;
    $('global-search-status').textContent=input.value.trim()?'Searching…':'Enter a word or phrase.';
    if(input.value.trim())searchTimer=setTimeout(()=>loadGlobalSearch(),220);
  };
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();clearTimeout(searchTimer);loadGlobalSearch();}};
  handler('run-global-search',()=>{clearTimeout(searchTimer);loadGlobalSearch();});
  handler('more-search-results',()=>loadGlobalSearch(true));
  $('global-search-results').onclick=e=>{
    const b=e.target.closest('[data-search-result]');if(b)openSearchResult(searchResults[Number(b.dataset.searchResult)]);
  };
  input.focus();
  if(searchQuery.trim())loadGlobalSearch();
}
function renderGlobalSearchResults(keepScroll=false){
  const box=$('global-search-results'),scroll=box.scrollTop, sections=new Map();
  searchResults.forEach((r,i)=>{
    if(!sections.has(r.section))sections.set(r.section,[]);
    sections.get(r.section).push({r,i});
  });
  box.innerHTML=[...sections.entries()].map(([section,items])=>'<section class="search-section"><h3>'+esc(section)+'</h3>'+
    items.map(({r,i})=>'<button type="button" class="search-result" data-search-result="'+i+'"><div class="line"><strong>'+esc(r.title)+'</strong>'+(r.hidden&&host()?hiddenEye():'')+(r.created_at?'<time>'+esc(new Date(r.created_at).toLocaleString([],{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}))+'</time>':'')+'</div><span class="search-context">'+esc(r.context)+'</span>'+(r.snippet?'<span class="search-snippet">'+esc(r.snippet)+'</span>':'')+'</button>').join('')+'</section>').join('');
  $('global-search-status').textContent=searchTotal?('Showing '+searchResults.length+' of '+searchTotal+' result'+(searchTotal===1?'':'s')):'No matching results.';
  $('more-search-results').hidden=searchNext===null;
  $('more-search-results').disabled=false;
  box.scrollTop=keepScroll?scroll:0;
}
async function loadGlobalSearch(append=false,keepScroll=false){
  if(modalType!=='global-search'||!state?.me)return;
  const input=$('global-search-input'),query=input.value.trim(),ticket=++searchEpoch;
  searchQuery=input.value;
  if(!query){searchResults=[];searchTotal=0;searchNext=null;renderGlobalSearchResults();$('global-search-status').textContent='Enter a word or phrase.';return;}
  if(append&&searchNext===null)return;
  const offset=append?searchNext:0;
  $('more-search-results').disabled=true;
  if(!append&&!keepScroll){searchResults=[];$('global-search-results').innerHTML='';$('more-search-results').hidden=true;}
  $('global-search-status').textContent='Searching…';
  try{
    const result=await api('/search?q='+encodeURIComponent(query)+'&offset='+offset);
    if(ticket!==searchEpoch||modalType!=='global-search'||$('global-search-input').value.trim()!==query)return;
    if(append&&searchRevision!=null&&result.revision!==searchRevision){loadGlobalSearch(false,true);return;}
    searchRevision=result.revision;
    searchResults=append?[...searchResults,...result.results]:result.results;
    searchTotal=result.total;searchNext=result.next_offset;
    renderGlobalSearchResults(append||keepScroll);
  }catch(e){
    if(ticket!==searchEpoch||modalType!=='global-search')return;
    searchResults=[];searchTotal=0;searchNext=null;$('global-search-results').innerHTML='';$('more-search-results').hidden=true;
    $('global-search-status').textContent=e.message;
  }
}
async function openSearchResult(hit){
  if(!hit||modalType!=='global-search'||searchNavigating)return;
  const ticket=++searchVisitEpoch;
  searchNavigating=true;searchEpoch++;clearTimeout(searchTimer);
  const current=()=>ticket===searchVisitEpoch&&modalType==='global-search'&&modal.open;
  try{
    if(hit.kind==='node'){
      const result=await api('/search/nodes/'+encodeURIComponent(hit.map_id)+'/'+encodeURIComponent(hit.node_id));
      if(!current())return;
      const n=result.node, matching=n.tabs.findIndex(t=>t.title===hit.tab_title);
      tabIndex=n.tabs[hit.tab_index]?.title===hit.tab_title?hit.tab_index:matching>=0?matching:Math.max(0,Math.min(hit.tab_index,n.tabs.length-1));
      readNode={id:n.id,map:hit.map_id,mapName:result.map_name,search:true,selectedSprites:[]};
      renderRead(n);
    }else if(hit.kind==='sprite'){
      const s=await api('/search/sprites/'+encodeURIComponent(hit.sprite_id));
      if(!current())return;
      spriteModalId=s.id;spriteReadTab='public';spriteReadSearch={id:s.id};renderSpriteDetails(s);
    }else{
      await refresh(true);if(!current())return;
      if(hit.kind==='session_message'){
        closeModal();setSideTab('chat');
        if(!jumpToMessage($('messages'),hit.message_id))toast('That message is no longer available.');
      }else{
        if(!quests().some(q=>q.id===hit.quest_id))throw new Error('This quest is no longer available to you.');
        closeModal();openQuest(hit.quest_id);
        if(hit.kind==='quest_message'){questSearchJump={questId:hit.quest_id,messageId:hit.message_id};setQuestTab('chat');}
      }
    }
  }catch(e){
    if(current()){toast(e.message);loadGlobalSearch(false,true);}
  }finally{if(ticket===searchVisitEpoch)searchNavigating=false;}
}
async function refreshSearchedNode(){
  const ref=readNode,ticket=ref.refreshEpoch=(ref.refreshEpoch||0)+1;
  try{
    const result=await api('/search/nodes/'+encodeURIComponent(ref.map)+'/'+encodeURIComponent(ref.id));
    if(modalType!=='node-read'||readNode!==ref||ticket!==ref.refreshEpoch)return;
    const n=result.node;ref.mapName=result.map_name;
    if(ref.signature!==JSON.stringify([n,spritesAt(ref.map,n.id),spriteGroups(),locationGroups()])){tabIndex=Math.min(tabIndex,n.tabs.length-1);renderRead(n);}
  }catch(e){if(modalType==='node-read'&&readNode===ref&&ticket===ref.refreshEpoch&&(e.status===404||e.status===401||e.status===403)){closeModal();$('modal-content').innerHTML='';toast('This location is no longer available.');}}
}
async function refreshSearchedSprite(){
  const ref=spriteReadSearch,ticket=ref.refreshEpoch=(ref.refreshEpoch||0)+1;
  try{
    const s=await api('/search/sprites/'+encodeURIComponent(ref.id));
    if(modalType==='sprite-read'&&spriteReadSearch===ref&&ticket===ref.refreshEpoch&&spriteReadSignature!==JSON.stringify(s))renderSpriteDetails(s);
  }catch(e){if(modalType==='sprite-read'&&spriteReadSearch===ref&&ticket===ref.refreshEpoch&&(e.status===404||e.status===401||e.status===403)){closeModal();$('modal-content').innerHTML='';toast('This sprite is no longer available.');}}
}
function renderParty() {
  const profiles=state.profiles||[];
  $('party-count').textContent=profiles.length;
  $('party-list').innerHTML=profiles.map(p=>'<div class="party-member" title="'+esc(p.name+(p.role==='host'?' (Host)':''))+'">'+avatar(p)+'<span>'+esc(p.name)+(p.role==='host'?' ♜':'')+'</span></div>').join('');
}
function showModal(type, html) {
  modalType=type; $('modal-content').innerHTML='<div class="modal-inner">'+html+'</div>';
  if(!modal.open)modal.showModal();
}
function closeModal() { pathEpoch++;if(modal.open)modal.close(); modalType=''; }
function header(title,subtitle='',closable=true) { return '<div class="modal-head"><div><h2>'+esc(title)+'</h2>'+(subtitle?'<p>'+esc(subtitle)+'</p>':'')+'</div>'+(closable?'<button class="close" id="modal-close" type="button" aria-label="Close">×</button>':'')+'</div>'; }
function errorBox(){return '<div id="modal-error" class="error" role="alert"></div>';}
function error(e){const el=$('modal-error'); if(el)el.textContent=e.message||String(e);else toast(e.message||String(e));}
function handler(id,fn){const el=$(id);if(el)el.addEventListener('click',fn);}
function submit(id,fn){$(id).addEventListener('submit',async e=>{e.preventDefault();const btn=e.currentTarget.querySelector('button[type=submit]');if(btn)btn.disabled=true;try{await fn(e.currentTarget);}catch(e){error(e);}finally{if(btn)btn.disabled=false;}});}
function wireClose(){handler('modal-close',closeModal);}
modal.addEventListener('cancel',e=>{if(!state?.me){e.preventDefault();}else {pathEpoch++;modalType='';}});
function trackCampaignDay(previous){
  if(!state?.me||!Number.isInteger(state.campaign_day))return;
  const key='atlastable-campaign-day:'+state.me.id;
  let last=previous;
  try{
    if(!Number.isInteger(last)){const raw=localStorage.getItem(key);if(raw!==null)last=Number(raw);}
    localStorage.setItem(key,String(state.campaign_day));
  }catch{}
  if(!Number.isInteger(last)||last===state.campaign_day)return;
  const delta=state.campaign_day-last,days=Math.abs(delta);
  $('day-notice-title').textContent=(delta>0?'Time has advanced by: ':'Time has gone back by: ')+days+' day'+(days===1?'':'s');
  $('day-notice-detail').textContent='Campaign day '+state.campaign_day+' · Quest deadlines updated.';
  $('day-notice').hidden=false;
  clearTimeout(dayNoticeTimer);dayNoticeTimer=setTimeout(()=>$('day-notice').hidden=true,10000);
}
function daysBadge(q){
  if(q.completed)return '<span class="quest-badge completed">✓ Complete</span>';
  const d=q.days_left;
  const label=d<0?Math.abs(d)+' day'+(d===-1?'':'s')+' overdue':d===0?'Due today':d+' day'+(d===1?'':'s')+' left';
  return '<span class="quest-badge '+(d<0?'overdue':d===0?'due':'')+'">'+esc(label)+'</span>';
}
function assigneeLabel(q){const ids=assignedIds(q).filter(id=>profile(id).role!=='host');return q.all_players?'Whole group':ids.length?ids.length+' assigned player'+(ids.length===1?'':'s'):'Unassigned';}
function questChatOpen(){return sideTab==='quests'&&questTab==='chat'&&!!selectedQuest();}
function resetQuestChat(){
  questSearchJump=null;questChatEpoch++;questChatLoadedId=null;questChatSignature='';
  $('quest-messages').innerHTML='';$('quest-chat-input').value='';
}
function setSideTab(tab){
  if(!state)return;
  sideTab=tab;
  if(tab==='chat'){questSearchJump=null;questChatEpoch++;}
  renderQuestPanel();renderSidebar();renderMap();
  if(tab==='chat')jumpToActiveChat();
  else if(questChatOpen())pollQuestChat();
}
function setQuestTab(tab){
  questTab=tab;if(tab!=='chat')questSearchJump=null;questChatEpoch++;renderQuestPanel();
  if(tab==='chat')pollQuestChat();
}
function openQuest(id){
  const q=quests().find(q=>q.id===id);if(!q)return;
  if(selectedQuestId!==id)resetQuestChat();
  selectedQuestId=id;questTab='details';sideTab='quests';questPreview=true;editMode=false;moveDraft=null;routeMode=false;routeFrom=null;travelSelection=null;
  renderQuestPanel();renderSidebar();renderMap();focusQuestMarker(q);
}
function closeQuest(){
  selectedQuestId=null;questPreview=false;questTab='details';resetQuestChat();
  renderQuestPanel();renderSidebar();renderMap();
}
function focusQuestMarker(q){
  const n=questNode(q);if(!n||displayMap()?.id!==q.map_id)return;
  layoutMap();
  const px=viewport.left+n.x*viewport.w,py=viewport.top+n.y*viewport.h;
  const view=$('map-viewport');
  if(px<50||px>view.clientWidth-50||py<50||py>view.clientHeight-65){
    viewport.panX=(.5-n.x)*viewport.w;viewport.panY=(.5-n.y)*viewport.h;layoutMap();
  }
}
function renderQuestPanel(){
  const q=selectedQuest(),open=sideTab==='quests',list=quests(),inChat=questTab==='chat';
  $('side-chat-tab').classList.toggle('active',!open);$('side-chat-tab').setAttribute('aria-selected',String(!open));
  $('side-quests-tab').classList.toggle('active',open);$('side-quests-tab').setAttribute('aria-selected',String(open));
  $('chat-panel').hidden=open;$('quests-panel').hidden=!open;
  $('quests-tab-count').textContent=list.filter(q=>!q.completed).length;
  $('quest-list-view').hidden=!!q;$('quest-detail-view').hidden=!q;
  $('campaign-day').textContent=state?.campaign_day||1;
  $('change-time').disabled=!host();
  $('quest-summary').textContent=list.filter(q=>!q.completed).length+' active · '+list.filter(q=>q.completed).length+' complete';
  const ordered=[...list].sort((a,b)=>Number(a.completed)-Number(b.completed)||a.days_left-b.days_left||a.title.localeCompare(b.title));
  $('quest-list').innerHTML=ordered.map(item=>'<button class="quest-card '+(item.completed?'completed':'')+'" data-quest="'+esc(item.id)+'"><div class="quest-card-title"><span>'+(item.completed?'✓':'⚑')+'</span>'+esc(item.title)+'</div><div class="line">'+daysBadge(item)+'<span class="subtle">'+esc(assigneeLabel(item))+'</span></div></button>').join('')||
    '<div class="quest-empty"><span>⚑</span>'+(host()?'No quests yet.<br>Use + to create your first quest.':'No quests assigned to you yet.')+'</div>';
  if(!q){$('quest-messages').innerHTML='';return;}
  $('quest-title').textContent=q.title;
  $('quest-deadline').innerHTML=daysBadge(q)+'<span class="subtle">Campaign days</span>';
  $('quest-details-tab').classList.toggle('active',!inChat);$('quest-details-tab').setAttribute('aria-selected',String(!inChat));
  $('quest-chat-tab').classList.toggle('active',inChat);$('quest-chat-tab').setAttribute('aria-selected',String(inChat));
  $('quest-details').hidden=inChat;$('quest-chat-panel').hidden=!inChat;
  const m=questMap(q),n=questNode(q),c=n?category(n.category):null;
  const effective=assignedIds(q).filter(id=>profile(id).role!=='host');
  const assigned=q.all_players?'<div class="subtle">Whole group · includes new players</div>':
    ((q.group_names||[]).length?'<div class="quest-group-names">'+q.group_names.map(name=>'<span class="group-chip">'+esc(name)+'</span>').join('')+'</div>':'')+
    (effective.length?effective.map(id=>{const p=profile(id);return '<div class="quest-member">'+avatar(p)+'<span>'+esc(p.name)+'</span></div>';}).join(''):'<div class="subtle">No players assigned yet.</div>');
  $('quest-details').innerHTML='<div class="quest-details-group"><span class="eyebrow">DESCRIPTION</span><div class="quest-description">'+(q.description?esc(q.description):'<span class="subtle">No description yet.</span>')+'</div></div><div class="quest-details-group"><span class="eyebrow">ASSIGNED TO</span><div class="quest-assigned">'+assigned+'</div></div>'+(n?'<div class="quest-details-group"><span class="eyebrow">LINKED LOCATION</span><button class="quest-location" id="focus-quest-location"><span class="node-icon" style="color:'+esc(c.color)+'">'+esc(c.icon)+'</span><div><strong>'+esc(n.title)+'</strong><small>'+esc(m.name)+'</small></div><span>⌖</span></button></div>':'');
  handler('focus-quest-location',()=>{questPreview=true;editMode=false;routeMode=false;routeFrom=null;travelSelection=null;renderMap();renderSidebar();focusQuestMarker(q);});
  $('quest-chat-input').disabled=!state.me;
}
async function pollQuestChat(){
  if(!questChatOpen())return;
  const id=selectedQuestId,epoch=++questChatEpoch,box=$('quest-messages');
  if(questChatLoadedId!==id)box.innerHTML='<div class="chat-empty">Loading quest conversation…</div>';
  try{
    const msgs=await api('/quests/'+id+'/messages');
    if(epoch!==questChatEpoch||id!==selectedQuestId||!questChatOpen())return;
    const signature=JSON.stringify([msgs,state.profiles]);
    if(questChatLoadedId===id&&signature===questChatSignature){applyQuestSearchJump();return;}
    const toBottom=questChatLoadedId!==id||box.scrollHeight-box.scrollTop-box.clientHeight<85;
    questChatLoadedId=id;questChatSignature=signature;
    box.innerHTML=messageMarkup(msgs)||'<div class="chat-empty"><span class="chat-icon">◈</span>No quest messages yet.</div>';
    if(toBottom)box.scrollTop=box.scrollHeight;
    applyQuestSearchJump();
  }catch(e){
    if(epoch!==questChatEpoch||id!==selectedQuestId||!questChatOpen())return;
    if(e.status===404||e.status===401){closeQuest();toast('This quest is no longer assigned to you.');refresh(true);}
    else {box.innerHTML='<div class="chat-empty">Could not load quest chat. Reconnecting…</div>';questChatLoadedId=null;}
  }
}
function openQuestEditor(q=null){
  if(!host())return;
  const maps=state.maps||[], profiles=(state.profiles||[]).filter(p=>p.role!=='host');
  const linked=q?.map_id&&q?.node_id?q.map_id+':'+q.node_id:'';
  const options=locationOptions(maps,linked);
  const group=q?.all_players??true;
  showModal('quest-edit',header(q?'Edit quest':'New quest','Set the objective, deadline, and who can see it.')+
    '<form id="quest-form" class="tab-content"><div class="field"><label for="quest-name">Quest title</label><input id="quest-name" maxlength="100" required value="'+esc(q?.title||'')+'" placeholder=" "></div><div class="field"><label for="quest-description">Description</label><textarea id="quest-description" maxlength="12000" rows="4" placeholder="What does the party need to do?">'+esc(q?.description||'')+'</textarea></div><div class="field"><label for="quest-days">Days left to complete</label><input id="quest-days" required type="number" min="'+(q?-1000000:0)+'" max="1000000" step="1" value="'+esc(q?.days_left??7)+'"><span class="subtle">Counts down when the host advances campaign time.</span></div><div class="field"><label for="quest-node">Relevant location (optional)</label><select id="quest-node"><option value="">No linked location</option>'+options+'</select><span class="subtle">Selecting this quest highlights the location on its map.</span></div><div class="field"><span class="field-label">Assign quest</span><label class="check-line"><input id="quest-all" type="checkbox" '+(group?'checked':'')+'> Whole group</label><div id="quest-assign-list" class="quest-assign">'+(profiles.map(p=>'<label class="check-line"><input name="assignee" type="checkbox" value="'+esc(p.id)+'" '+(q?.assignees.includes(p.id)?'checked':'')+'>'+avatar(p)+'<span>'+esc(p.name)+'</span></label>').join('')||'<span class="subtle">No other registered players yet.</span>')+'</div>'+(spriteGroups().length?'<span class="field-label">Sprite groups</span><div id="quest-group-list" class="quest-assign">'+spriteGroups().map(g=>{
      const count=new Set(membersOf(g.id).filter(s=>s.owner_id&&profile(s.owner_id).role!=='host').map(s=>s.owner_id)).size;
      return '<label class="check-line"><input name="quest-group" type="checkbox" value="'+esc(g.id)+'" '+((q?.group_ids||[]).includes(g.id)?'checked':'')+'><span>'+esc(g.name)+' <span class="subtle">· '+count+' player'+(count===1?'':'s')+'</span></span></label>';
    }).join('')+'</div><span class="subtle">Group members’ owners get quest and chat access. Changes to group membership update access automatically.</span>':'')+'<span class="subtle">The host always has access. New players can be added later.</span></div>'+(q?'<label class="check-line"><input id="quest-completed" type="checkbox" '+(q.completed?'checked':'')+'> Mark as complete</label>':'')+errorBox()+'<div class="modal-actions">'+(q?'<button type="button" id="delete-quest" class="btn danger">Delete quest</button>':'')+'<div class="spacer"></div><button type="submit" class="btn primary">'+(q?'Save changes':'Create quest')+'</button></div></form>');
  wireClose();
  const toggleAssign=()=>{const isAll=$('quest-all').checked;$('quest-assign-list').classList.toggle('group-selected',isAll);$('quest-group-list')?.classList.toggle('group-selected',isAll);document.querySelectorAll('input[name="assignee"],input[name="quest-group"]').forEach(el=>el.disabled=isAll);};
  $('quest-all').onchange=toggleAssign;toggleAssign();
  submit('quest-form',async()=>{
    const [mapId,nodeId]=$('quest-node').value.split(':');
    const body={title:$('quest-name').value,description:$('quest-description').value,days_left:Number($('quest-days').value),all_players:$('quest-all').checked,assignees:[...document.querySelectorAll('input[name="assignee"]:checked')].map(el=>el.value),group_ids:[...document.querySelectorAll('input[name="quest-group"]:checked')].map(el=>el.value),map_id:mapId||null,node_id:nodeId||null,completed:$('quest-completed')?.checked||false};
    const item=await api('/quests'+(q?'/'+q.id:''),q?'PUT':'POST',body);
    closeModal();await refresh(true);openQuest(item.id);toast(q?'Quest updated.':'Quest created.');
  });
  handler('delete-quest',async()=>{if(!confirm('Delete this quest and its private chat history?'))return;try{await api('/quests/'+q.id,'DELETE');closeModal();closeQuest();await refresh(true);toast('Quest deleted.');}catch(e){error(e);}});
}
function openDayModal(){
  if(!host())return;
  showModal('campaign-day',header('Change campaign time','Advancing time updates quests and started journeys. Going back corrects the day and quests, but does not undo sprite movements.')+
    '<form id="day-form" class="tab-content"><div class="time-current"><span class="eyebrow">CURRENT CAMPAIGN DAY</span><strong>'+esc(state.campaign_day||1)+'</strong></div><div class="field"><label for="day-value">Number of days</label><input type="number" id="day-value" required min="1" max="1000000" step="1" value="1"></div>'+errorBox()+'<div class="modal-actions"><button type="button" id="rewind-time" class="btn quiet">← Go back</button><button type="submit" id="forward-time" class="btn primary">Advance time →</button></div></form>');
  wireClose();
  const change=async direction=>{
    const input=$('day-value');
    if(!input.reportValidity())return;
    const n=Number(input.value);
    if(!Number.isInteger(n)||n<1)throw new Error('Enter a positive whole number of days.');
    await api('/campaign/time','POST',{delta:direction*n});
    closeModal();await refresh(true);
  };
  submit('day-form',async()=>{const back=$('rewind-time');back.disabled=true;try{await change(1);}finally{back.disabled=false;}});
  handler('rewind-time',async()=>{const back=$('rewind-time'),forward=$('forward-time');back.disabled=forward.disabled=true;try{await change(-1);}catch(e){error(e);}finally{back.disabled=forward.disabled=false;}});
}
function openProfile(first=false) {
  const me=state?.me;
  showModal('profile',header(first?'Welcome to SIMP':'Your profile',first?'Choose your name and an optional photo. This browser will remember your profile.':'Update your name or photo.',!first)+
    '<form id="profile-form" class="tab-content"><div class="field"><label for="username">Username</label><input id="username" name="name" maxlength="32" required placeholder="e.g. bandaid laguz" value="'+esc(me?.name||'')+'"></div><div class="field"><label for="avatar-file">Profile photo (optional)</label><input name="avatar" id="avatar-file" type="file" accept="image/png,image/jpeg,image/webp"><span class="subtle">PNG, JPG or WebP · up to 3 MB</span>'+(me?.avatar?'<label><input style="width:auto" name="remove_avatar" type="checkbox" value="true"> Remove current photo</label>':'')+'</div>'+errorBox()+'<div class="modal-actions"><button class="btn primary" type="submit">'+(first?'Join':'Save profile')+'</button></div></form>');
  wireClose();
  submit('profile-form',async form=>{await api('/profile','POST',new FormData(form));closeModal();await refresh(true);toast(first?'Welcome!':'Profile saved.');});
}
function openHost() {
  if(host()){
    showModal('host',header('Host controls','This profile has permission to make campaign changes.')+errorBox()+'<div class="modal-actions"><button class="btn ghost" id="leave-host">Switch to player mode</button><button class="btn primary" id="done-host">Done</button></div>');
    wireClose();handler('done-host',closeModal);handler('leave-host',async()=>{try{await api('/host/leave','POST');closeModal();await refresh(true);}catch(e){error(e);}});return;
  }
  if(!state?.me){openProfile(true);return;}
  showModal('host',header('Unlock host access','Copy/Paste the private host key in the data folder.')+
    '<form id="host-form" class="tab-content"><div class="field"><label for="host-key">Host key</label><input id="host-key" type="password" required autocomplete="off" placeholder="Server host key"></div>'+errorBox()+'<div class="modal-actions"><button type="submit" class="btn primary">Unlock host mode</button></div></form>');
  wireClose();submit('host-form',async()=>{await api('/host','POST',{key:$('host-key').value});closeModal();await refresh(true);toast('Host mode enabled.');});
}
function openUpload(){
  showModal('upload',header('Upload a map',' ')+
    '<form id="map-form" class="tab-content"><div class="field"><label for="map-name">Map name</label><input id="map-name" name="name" maxlength="80" required placeholder=" "></div><div class="field"><label for="map-file">Map image</label><input id="map-file" name="image" type="file" accept="image/png,image/jpeg,image/webp" required><span class="subtle">PNG, JPG or WebP · up to 25 MB</span></div>'+errorBox()+'<div class="modal-actions"><button class="btn primary" type="submit">Upload map</button></div></form>');
  wireClose();$('map-file').addEventListener('change',()=>{if(!$('map-name').value&&$('map-file').files[0])$('map-name').value=$('map-file').files[0].name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').slice(0,80);});
  submit('map-form',async form=>{await api('/maps','POST',new FormData(form));closeModal();await refresh(true);toast('Map uploaded and selected.');});
}
function openNewSession(){
  const s=session();
  showModal('session',header('Start a new session','Chat is saved separately for each session. Locations remain attached to their maps.')+
    '<form id="session-form" class="tab-content"><div class="field"><label for="session-name">Session name</label><input id="session-name" required maxlength="80" value="Session '+((state.sessions||[]).length+1)+'"></div><div class="field"><label for="session-map">Map</label><select id="session-map"><option value="">No map</option>'+state.maps.map(m=>'<option value="'+esc(m.id)+'" '+(m.id===s?.map_id?'selected':'')+'>'+esc(m.name)+'</option>').join('')+'</select></div>'+errorBox()+'<div class="modal-actions"><button class="btn primary" type="submit">Start session</button></div></form>');
  wireClose();submit('session-form',async()=>{await api('/sessions','POST',{name:$('session-name').value,map_id:$('session-map').value||null});closeModal();await refresh(true);toast('New session started.');});
}
function openRenameSession(id){
  if(!host())return;
  const item=(state.sessions||[]).find(s=>s.id===id);if(!item)return;
  showModal('session-rename',header('Rename session','The session keeps its existing map and chat history.')+
    '<form id="rename-session-form" class="tab-content"><div class="field"><label for="rename-session-name">Session title</label><input id="rename-session-name" required maxlength="80" value="'+esc(item.name)+'"></div>'+errorBox()+'<div class="modal-actions"><button class="btn primary" type="submit">Save title</button></div></form>');
  wireClose();submit('rename-session-form',async()=>{await api('/sessions/'+id,'PATCH',{name:$('rename-session-name').value});closeModal();await refresh(true);toast('Session renamed.');});
}
function openNode(id){
  if(moveDraft)return;
  const m=displayMap(),n=m?.nodes.find(x=>x.id===id);if(!n)return;
  if(host()&&m.id===activeMap()?.id&&travelSelection){openMoveDialog(travelSelection,n.id);return;}
  if(host()&&m.id===activeMap()?.id&&editMode&&routeMode){pickRouteNode(m.id,n.id);return;}
  if(editMode&&host()&&m.id===activeMap()?.id){moveDraft=null;openEditor(m.id,clone(n));}
  else {readNode={id:n.id,map:m.id,selectedSprites:[]};tabIndex=0;renderRead(n);}
}
function renderRead(n){
  if(readNode){
    const here=spritesAt(readNode.map,n.id);
    readNode.selectedSprites=(readNode.selectedSprites||[]).filter(id=>here.some(s=>s.id===id));
    readNode.signature=JSON.stringify([n,here,spriteGroups(),locationGroups()]);
  }
  const c=category(n.category),t=n.tabs[tabIndex]||n.tabs[0];
  showModal('node-read',header(n.title,readNode.search?readNode.mapName:'')+
    '<span class="category-pill" style="color:'+esc(c.color)+'">'+esc(c.icon)+' &nbsp;'+esc(c.name)+'</span>'+(locationGroupName(n.group_id)?'<span class="location-group-chip">'+esc(locationGroupName(n.group_id))+'</span>':'')+(host()&&n.hidden?'<div class="visibility-status">'+hiddenEye()+' Hidden from players</div>':'')+'<div class="tabbar" role="tablist">'+n.tabs.map((t,i)=>'<button type="button" class="tab '+(i===tabIndex?'active':'')+'" data-readtab="'+i+'" role="tab" aria-selected="'+(i===tabIndex)+'">'+esc(t.title)+'</button>').join('')+'</div><div class="node-read">'+(t?.text?esc(t.text):'<span class="subtle">No description has been added yet.</span>')+'</div>'+nodeSpritesHTML(readNode.map,n.id)+'<div class="modal-actions">'+(readNode.search?'<button class="btn quiet" id="back-node-search">← Search results</button>':'')+(host()&&readNode.map===activeMap()?.id?'<button class="btn" id="edit-read">Edit location</button>':'')+'<button class="btn primary" id="close-read">Close</button></div>');
  wireClose();handler('close-read',closeModal);handler('back-node-search',openGlobalSearch);handler('edit-read',()=>{editMode=true;renderMap();openEditor(readNode.map,clone(n));});
  document.querySelectorAll('[data-view-sprite]').forEach(b=>b.onclick=()=>openSpriteDetails(b.dataset.viewSprite));
  document.querySelectorAll('[data-move-sprite]').forEach(b=>b.onclick=()=>startMove(b.dataset.moveSprite));
  wireNodeGroupMovement(n);
  document.querySelectorAll('[data-readtab]').forEach(b=>b.onclick=()=>{tabIndex=Number(b.dataset.readtab);renderRead(n);});
}
function spriteLabel(s){
  return '<span class="sprite-label '+(s.role==='npc'?'npc':'')+'">'+(s.role==='player'?'Player':'NPC')+'</span>'+(host()&&(s.hidden||s.map_hidden)?'<span class="visibility-status">'+hiddenEye()+' Hidden</span>':'');
}
function spriteRow(s,actions='',prefix=''){
  const groups=host()?groupNames(s):[];
  return '<div class="sprite-row">'+prefix+'<img class="sprite-thumb" src="'+esc(s.image)+'" alt=""><div class="sprite-list-body"><strong>'+esc(s.name)+'</strong>'+spriteLabel(s)+'<span class="subtle">'+esc(spriteOwner(s))+' · '+esc(spriteLocation(s))+'</span>'+
    (groups.length?'<div class="sprite-group-chips">'+groups.map(name=>'<span class="group-chip">'+esc(name)+'</span>').join('')+'</div>':'')+'</div>'+actions+'</div>';
}
function nodeSpritesHTML(mapId,nodeId){
  const here=spritesAt(mapId,nodeId);
  if(!here.length)return '';
  const canMove=host()&&mapId===activeMap()?.id;
  const selected=readNode?.selectedSprites||[];
  const groups=spriteGroups().map(g=>({g,count:here.filter(s=>(s.group_ids||[]).includes(g.id)).length})).filter(item=>item.count);
  return '<div class="node-sprites"><span class="eyebrow">SPRITES AT THIS LOCATION</span>'+
    (canMove?'<div class="group-move-tools"><div class="line"><button type="button" class="btn quiet" id="select-all-sprites">Select all</button><button type="button" class="btn quiet" id="clear-selected-sprites">Clear</button><button type="button" class="btn primary" id="move-selected-sprites" '+(!selected.length?'disabled':'')+'>Move selected'+(selected.length?' ('+selected.length+')':'')+' ↗</button></div>'+
    (groups.length?'<select id="select-location-group" aria-label="Add sprites from a group"><option value="">Add group at this location…</option>'+groups.map(({g,count})=>'<option value="'+esc(g.id)+'">'+esc(g.name)+' ('+count+')</option>').join('')+'</select>':'')+'</div>':'')+
    here.map(s=>spriteRow(s,'<button type="button" class="btn quiet" data-view-sprite="'+esc(s.id)+'">View</button>'+(canMove?'<button type="button" class="btn" data-move-sprite="'+esc(s.id)+'">Move ↗</button>':''),
    canMove?'<input class="sprite-select" type="checkbox" data-select-sprite="'+esc(s.id)+'" aria-label="Select '+esc(s.name)+'" '+(selected.includes(s.id)?'checked':'')+'>':'')).join('')+'</div>';
}
function wireNodeGroupMovement(n){
  if(!host()||readNode?.map!==activeMap()?.id||!$('move-selected-sprites'))return;
  const here=spritesAt(readNode.map,n.id);
  const apply=ids=>{
    readNode.selectedSprites=[...new Set(ids)].filter(id=>here.some(s=>s.id===id));
    document.querySelectorAll('[data-select-sprite]').forEach(b=>b.checked=readNode.selectedSprites.includes(b.dataset.selectSprite));
    const button=$('move-selected-sprites'),count=readNode.selectedSprites.length;
    button.disabled=!count;button.textContent='Move selected'+(count?' ('+count+')':'')+' ↗';
  };
  document.querySelectorAll('[data-select-sprite]').forEach(b=>b.onchange=()=>apply([...document.querySelectorAll('[data-select-sprite]:checked')].map(el=>el.dataset.selectSprite)));
  handler('select-all-sprites',()=>apply(here.map(s=>s.id)));
  handler('clear-selected-sprites',()=>apply([]));
  if($('select-location-group'))$('select-location-group').onchange=()=>{
    const id=$('select-location-group').value;
    if(id)apply([...readNode.selectedSprites,...here.filter(s=>(s.group_ids||[]).includes(id)).map(s=>s.id)]);
    $('select-location-group').value='';
  };
  handler('move-selected-sprites',()=>startMove(readNode.selectedSprites));
}
function pickRouteNode(mapId,nodeId){
  if(!routeFrom){routeFrom=nodeId;renderMap();return;}
  if(routeFrom===nodeId){toast('Select a different location.');return;}
  const a=routeFrom;routeFrom=null;renderMap();openRouteEditor(mapId,a,nodeId);
}
function openRouteEditor(mapId,aId,bId){
  if(!host())return;
  const a=nodeById(mapId,aId),b=nodeById(mapId,bId);if(!a||!b)return;
  const existing=routesFor(mapId).find(r=>(r.a===aId&&r.b===bId)||(r.a===bId&&r.b===aId));
  showModal('route-edit',header(existing?'Edit travel route':'Connect locations','Travel is possible in either direction. Longer journeys can use multiple connected routes.')+
    '<div class="travel-route-label"><strong>'+esc(a.title)+'</strong><span>↔</span><strong>'+esc(b.title)+'</strong></div><form id="route-form" class="tab-content"><div class="field"><label for="route-days">Travel time (whole days)</label><input id="route-days" type="number" min="1" max="1000000" step="1" required value="'+esc(existing?.days??1)+'"></div>'+errorBox()+'<div class="modal-actions">'+(existing?'<button type="button" class="btn danger" id="delete-route">Delete route</button>':'')+'<div class="spacer"></div><button class="btn primary" type="submit">Save route</button></div></form>');
  wireClose();
  submit('route-form',async()=>{await api('/maps/'+mapId+'/routes','POST',{a:aId,b:bId,days:Number($('route-days').value)});closeModal();await refresh(true);toast('Travel route saved.');});
  handler('delete-route',async()=>{if(!confirm('Delete this route? Pending journeys will be recalculated. Started journeys keep their path.'))return;try{await api('/routes/'+existing.id,'DELETE');closeModal();await refresh(true);toast('Route deleted.');}catch(e){error(e);}});
}
function renderSpriteManager(){
  if(!state?.me)return;
  const m=activeMap(), canHost=host();
  const sprites=(state.sprites||[]).filter(s=>canHost?(!isPlaced(s)||s.map_id===m?.id):ownsSprite(s));
  const concealed=sprites.filter(s=>!canHost&&s.map_hidden);
  const pending=sprites.filter(s=>!isPlaced(s)&&!concealed.includes(s));
  const placed=sprites.filter(isPlaced);
  const rows=list=>list.map(s=>spriteRow(s,
    '<button type="button" class="btn quiet" data-view-sprite="'+esc(s.id)+'">View</button>'+
    '<button type="button" class="btn" data-edit-sprite="'+esc(s.id)+'">'+(canHost&&!isPlaced(s)?'Place / edit':'Edit')+'</button>'+
    (canHost&&isPlaced(s)&&!s.in_transit&&s.map_id===m?.id?'<button type="button" class="btn" data-manager-move="'+esc(s.id)+'">Move</button>':'')
  )).join('');
  showModal('sprites',header(canHost?'Manage sprites':'My sprites',canHost?(m?m.name:'No active map'):'Upload and edit your own characters.')+
    '<div class="line"><span class="eyebrow">'+sprites.length+' SPRITE'+(sprites.length===1?'':'S')+'</span><div class="sprite-manager-actions">'+(canHost?'<button type="button" class="btn" id="manage-sprite-groups">Groups</button>':'')+'<button type="button" class="btn primary" id="add-sprite">＋ Add sprite</button></div></div><div class="sprite-list">'+
    (concealed.length?'<span class="eyebrow">HIDDEN BY HOST</span>'+rows(concealed):'')+
    (pending.length?'<span class="eyebrow">AWAITING PLACEMENT</span>'+rows(pending):'')+
    (placed.length?(pending.length?'<span class="eyebrow">PLACED SPRITES</span>':'')+rows(placed):'')+
    (!sprites.length?'<div class="empty-list">'+(canHost?'No sprites on this map or awaiting placement.':'You haven’t uploaded a sprite yet.')+'</div>':'')+'</div>');
  wireClose();handler('add-sprite',()=>openSpriteEditor(m?.id));handler('manage-sprite-groups',renderGroupManager);
  document.querySelectorAll('[data-view-sprite]').forEach(b=>b.onclick=()=>openSpriteDetails(b.dataset.viewSprite));
  document.querySelectorAll('[data-edit-sprite]').forEach(b=>b.onclick=()=>{const s=spriteById(b.dataset.editSprite);if(s)openSpriteEditor(s.map_id||m?.id,s);});
  document.querySelectorAll('[data-manager-move]').forEach(b=>b.onclick=()=>startMove(b.dataset.managerMove));
}
function groupCheckboxes(selected=[]){
  return spriteGroups().map(g=>'<label class="check-line"><input type="checkbox" name="sprite-group" value="'+esc(g.id)+'" '+(selected.includes(g.id)?'checked':'')+'><span>'+esc(g.name)+'</span></label>').join('')||'<span class="subtle">No groups yet.</span>';
}
function renderGroupManager(){
  if(!host())return;
  showModal('sprite-groups',header('Sprite groups')+
    '<div class="field"><label for="group-create-name">New group name</label><div class="line"><input id="group-create-name" maxlength="80" placeholder="Group name"><button type="button" id="group-create" class="btn primary">Create</button></div></div><div class="sprite-list">'+
    (spriteGroups().map(g=>'<div class="sprite-row"><div class="sprite-list-body"><strong>'+esc(g.name)+'</strong><span class="subtle">'+membersOf(g.id).length+' sprite'+(membersOf(g.id).length===1?'':'s')+'</span><span class="subtle">'+esc(membersOf(g.id).map(s=>s.name).join(', '))+'</span></div><button class="btn quiet" type="button" data-rename-group="'+esc(g.id)+'">Rename</button><button class="btn danger" type="button" data-delete-group="'+esc(g.id)+'">Delete</button></div>').join('')||'<div class="empty-list">No groups yet.</div>')+'</div>'+errorBox()+
    '<div class="modal-actions"><button class="btn" type="button" id="back-sprite-manager">← Manage sprites</button><button class="btn primary" type="button" id="close-group-manager">Done</button></div>');
  wireClose();handler('back-sprite-manager',renderSpriteManager);handler('close-group-manager',closeModal);
  handler('group-create',async()=>{const b=$('group-create');b.disabled=true;try{await api('/sprite-groups','POST',{name:$('group-create-name').value});await refresh(true);renderGroupManager();}catch(e){error(e);b.disabled=false;}});
  document.querySelectorAll('[data-rename-group]').forEach(b=>b.onclick=()=>openGroupRename(b.dataset.renameGroup));
  document.querySelectorAll('[data-delete-group]').forEach(b=>b.onclick=async()=>{
    if(!confirm('Delete this group? Sprites and quests remain, but this group’s quest assignments will be removed. Active and pending journeys are unaffected.'))return;
    b.disabled=true;try{await api('/sprite-groups/'+b.dataset.deleteGroup,'DELETE');await refresh(true);renderGroupManager();}catch(e){error(e);b.disabled=false;}
  });
}
function openGroupRename(id){
  if(!host())return;
  const g=spriteGroups().find(g=>g.id===id);if(!g)return;
  showModal('sprite-group-rename',header('Rename group')+'<form id="group-rename-form" class="tab-content"><div class="field"><label for="group-name">Group name</label><input required maxlength="80" id="group-name" value="'+esc(g.name)+'"></div>'+errorBox()+'<div class="modal-actions"><button type="submit" class="btn primary">Save name</button></div></form>');
  wireClose();submit('group-rename-form',async()=>{await api('/sprite-groups/'+id,'PATCH',{name:$('group-name').value});await refresh(true);renderGroupManager();});
}
function spriteTabs(privateAllowed,selected='public'){
  return '<div class="tabbar" role="tablist" aria-label="Sprite description tabs"><button type="button" id="sprite-public-tab" class="tab '+(selected==='public'?'active':'')+'" role="tab" aria-selected="'+(selected==='public')+'" aria-controls="sprite-public-panel">Public description</button>'+
    (privateAllowed?'<button type="button" id="sprite-private-tab" class="tab '+(selected==='private'?'active':'')+'" role="tab" aria-selected="'+(selected==='private')+'" aria-controls="sprite-private-panel">Private notes</button>':'')+'</div>';
}
function openSpriteDetails(id){
  const s=spriteById(id);if(!s)return;
  spriteReadSearch=null;spriteModalId=id;spriteReadTab='public';renderSpriteDetails(s);
}
function renderSpriteDetails(s){
  const privateAllowed=canEditSprite(s);
  if(!privateAllowed)spriteReadTab='public';
  spriteReadSignature=JSON.stringify(s);
  const note=spriteReadTab==='private';
  const panelId=note?'sprite-private-panel':'sprite-public-panel';
  const text=note?s.private_notes:s.public_description;
  const canMove=host()&&isPlaced(s)&&s.map_id===activeMap()?.id;
  showModal('sprite-read',header(s.name)+
    '<div class="sprite-profile"><img src="'+esc(s.image)+'" class="sprite-profile-image" alt="Sprite image"><div class="sprite-list-body">'+spriteLabel(s)+'<strong>'+esc(s.owner_id?'Uploaded by '+spriteOwner(s):spriteOwner(s))+'</strong><span class="subtle">'+esc(spriteLocation(s))+'</span></div></div>'+
    spriteTabs(privateAllowed,spriteReadTab)+
    '<div id="'+panelId+'" role="tabpanel" aria-labelledby="'+(note?'sprite-private-tab':'sprite-public-tab')+'">'+
    (note?'<div class="sprite-private-notice">Only the sprite’s owner and the host can see these notes.</div>':'')+
    '<div class="node-read">'+(text?esc(text):'<span class="subtle">'+(note?'No private notes yet.':'No public description yet.')+'</span>')+'</div></div>'+
    '<div class="modal-actions"><button type="button" class="btn quiet" id="back-sprites">My sprites</button><div class="spacer"></div>'+
    (privateAllowed?'<button type="button" class="btn" id="edit-sprite-details">'+(host()&&!isPlaced(s)?'Place / edit':'Edit sprite')+'</button>':'')+
    (canMove?'<button type="button" class="btn primary" id="move-sprite-details">'+(s.in_transit?'View queue':'Move sprite ↗')+'</button>':'')+
    '<button class="btn '+(canMove?'':'primary')+'" type="button" id="close-sprite-details">Close</button></div>');
  if(spriteReadSearch)$('back-sprites').textContent='← Search results';else if(host())$('back-sprites').textContent='Manage sprites';
  wireClose();handler('close-sprite-details',closeModal);handler('back-sprites',()=>spriteReadSearch?openGlobalSearch():renderSpriteManager());
  handler('sprite-public-tab',()=>{spriteReadTab='public';renderSpriteDetails(spriteById(s.id)||s);});
  handler('sprite-private-tab',()=>{spriteReadTab='private';renderSpriteDetails(spriteById(s.id)||s);});
  handler('edit-sprite-details',()=>openSpriteEditor(s.map_id||activeMap()?.id,spriteById(s.id)));
  handler('move-sprite-details',()=>s.in_transit?renderQueue():startMove(s.id));
}
function openSpriteEditor(mapId,s=null){
  if(!state?.me||(s&&!canEditSprite(s)))return;
  const canHost=host();
  spriteModalId=s?.id||null;
  const maps=isPlaced(s)?[mapById(s.map_id)].filter(Boolean):(state.maps||[]);
  const defaultMap=mapById(mapId);
  const selected=s?(isPlaced(s)&&!s.in_transit?s.map_id+':'+s.node_id:''):(canHost&&defaultMap?.nodes.length?defaultMap.id+':'+defaultMap.nodes[0].id:'');
  const options=locationOptions(maps,selected);
  const location=canHost?(s?.in_transit?'<span class="subtle">This sprite is in transit. Finish or cancel its journey before repositioning it.</span>':
    '<div class="field"><label for="sprite-placement">Current location</label><select id="sprite-placement" '+(isPlaced(s)?'required':'')+'>'+
    (!isPlaced(s)?'<option value="" '+(!selected?'selected':'')+'>Awaiting placement</option>':'')+options+
    '</select>'+(s&&isPlaced(s)?'<span class="subtle">Changing location repositions the sprite without advancing time.</span>':!options?'<span class="subtle">Create a location before placing the sprite.</span>':'')+'</div>'):
    '<span class="subtle">'+esc(s?spriteLocation(s):'The host will place your sprite on the map.')+'</span>';
  showModal('sprite-edit',header(s?'Edit sprite':'Add sprite',s?(s.owner_id?'Uploaded by '+spriteOwner(s):spriteOwner(s)):(canHost?'':'Your sprite will be associated with your username.'))+
    '<form id="sprite-form" class="tab-content"><div class="field"><label for="sprite-name">Sprite name</label><input id="sprite-name" name="name" required maxlength="80" value="'+esc(s?.name||'')+'"></div>'+
    (canHost?'<div class="field"><label for="sprite-role">Sprite designation</label><select name="role" id="sprite-role"><option value="player" '+(s?.role!=='npc'?'selected':'')+'>Player / party (essential)</option><option value="npc" '+(s?.role==='npc'?'selected':'')+'>NPC (background travel)</option></select></div><label class="check-line visibility-setting"><input id="sprite-hidden" type="checkbox" '+(s?.hidden?'checked':'')+'>'+hiddenEye()+'<span>Hide from players</span></label>'+(s?.map_hidden&&!s.hidden?'<span class="subtle">This sprite is hidden while it is at or traveling through a hidden location.</span>':''):'')+location+
    (canHost?'<div class="field"><span class="field-label">Sprite groups</span><div id="sprite-group-checks" class="quest-assign">'+groupCheckboxes(s?.group_ids||[])+'</div><div class="line"><input id="new-sprite-group-name" maxlength="80" placeholder="New group name" aria-label="New group name"><button type="button" class="btn" id="create-sprite-group">＋ Create</button></div><span class="subtle">A sprite can belong to multiple groups.</span></div>':'')+
    '<div class="field"><label for="sprite-image">'+(s?'Replace sprite image (optional)':'Sprite image')+'</label>'+
    (s?'<img src="'+esc(s.image)+'" class="sprite-preview" alt="Current sprite">':'')+
    '<input id="sprite-image" name="image" type="file" accept="image/png,image/jpeg,image/webp" '+(s?'':'required')+'><span class="subtle">PNG, JPG or WebP · up to 5 MB. Transparent PNGs work best.</span></div>'+
    spriteTabs(true)+
    '<div id="sprite-public-panel" class="field" role="tabpanel" aria-labelledby="sprite-public-tab"><label for="sprite-public-description">Visible to everyone</label><textarea id="sprite-public-description" name="public_description" maxlength="12000" rows="5">'+esc(s?.public_description||'')+'</textarea></div>'+
    '<div id="sprite-private-panel" class="field" role="tabpanel" aria-labelledby="sprite-private-tab" hidden><div class="sprite-private-notice">Only you (the sprite’s owner) and the host can see these notes.</div><label for="sprite-private-notes">Private notes</label><textarea id="sprite-private-notes" name="private_notes" maxlength="12000" rows="5">'+esc(s?.private_notes||'')+'</textarea></div>'+
    errorBox()+'<div class="modal-actions">'+(s&&canHost?'<button type="button" class="btn danger" id="delete-sprite">Delete sprite</button>':'')+'<div class="spacer"></div><button type="submit" class="btn primary">'+(s?'Save sprite':'Add sprite')+'</button></div></form>');
  if(canHost)$('sprite-private-panel').querySelector('.sprite-private-notice').textContent='Only the sprite’s owner and the host can see these notes.';
  wireClose();
  const selectTab=which=>{
    const isPrivate=which==='private';
    $('sprite-public-panel').hidden=isPrivate;$('sprite-private-panel').hidden=!isPrivate;
    $('sprite-public-tab').classList.toggle('active',!isPrivate);$('sprite-private-tab').classList.toggle('active',isPrivate);
    $('sprite-public-tab').setAttribute('aria-selected',String(!isPrivate));$('sprite-private-tab').setAttribute('aria-selected',String(isPrivate));
  };
  handler('sprite-public-tab',()=>selectTab('public'));handler('sprite-private-tab',()=>selectTab('private'));
  handler('create-sprite-group',async()=>{
    const button=$('create-sprite-group'),input=$('new-sprite-group-name');
    const checked=[...document.querySelectorAll('input[name="sprite-group"]:checked')].map(el=>el.value);
    button.disabled=true;
    try{
      const group=await api('/sprite-groups','POST',{name:input.value});await refresh(true);
      if(modalType==='sprite-edit'&&$('sprite-group-checks')){
        $('sprite-group-checks').innerHTML=groupCheckboxes([...checked,group.id]);
        input.value='';toast('Group created. Save the sprite to assign it.');
      }
    }catch(e){error(e);}finally{button.disabled=false;}
  });
  submit('sprite-form',async form=>{
    const data=new FormData(form);
    if(canHost){data.set('group_ids',JSON.stringify([...document.querySelectorAll('input[name="sprite-group"]:checked')].map(el=>el.value)));data.set('hidden',String(!!$('sprite-hidden').checked));}
    if(canHost&&$('sprite-placement')?.value){const [mid,nid]=$('sprite-placement').value.split(':');data.set('map_id',mid);data.set('node_id',nid);}
    await api('/sprites'+(s?'/'+s.id:''),s?'PUT':'POST',data);closeModal();await refresh(true);renderSpriteManager();toast(s?'Sprite updated.':canHost?'Sprite added.':'Sprite uploaded. The host can now place it.');
  });
  handler('delete-sprite',async()=>{if(!s||!host()||!confirm('Delete this sprite? It will be removed from any journey; other group members will continue.'))return;try{await api('/sprites/'+s.id,'DELETE');closeModal();await refresh(true);renderSpriteManager();toast('Sprite deleted.');}catch(e){error(e);}});
}
function validMoveSelection(selection){
  const ids=[...new Set(selectedTravelIds(selection))], sprites=ids.map(spriteById), first=sprites[0];
  if(!host()||!first||sprites.some(s=>!s||!isPlaced(s))){toast('Place all selected sprites at a location first.');return null;}
  if(sprites.some(s=>s.in_transit)){renderQueue();return null;}
  if(first.map_id!==activeMap()?.id||sprites.some(s=>s.map_id!==first.map_id||s.node_id!==first.node_id)){
    toast('Select sprites at the same location on the active map.');return null;
  }
  return {ids,sprites,first};
}
function startMove(selection){
  const group=validMoveSelection(selection);if(!group)return;
  closeModal();travelSelection=group.ids;routeMode=false;routeFrom=null;editMode=false;moveDraft=null;questPreview=false;
  renderSidebar();renderMap();
}
async function openMoveDialog(selection,dest=null){
  const group=validMoveSelection(selection);if(!group)return;
  const {ids,sprites,first:s}=group,m=mapById(s.map_id);
  if(!m)return;
  if(dest===s.node_id){toast('Choose a different destination.');return;}
  pathEpoch++;travelSelection=null;renderMap();
  const options=locationOptions([m],dest,false,s.node_id);
  const groupTitle=ids.length===1?s.name:ids.length+' sprites together';
  showModal('move-sprite',header('Move '+groupTitle,ids.length>1?'One journey, one travel time, one arrival for all selected sprites.':'Choose a destination connected to the sprite’s current location.')+
    '<div class="sprite-list move-members">'+sprites.map(x=>spriteRow(x)).join('')+'</div><div class="field"><label for="move-destination">Final destination</label><select id="move-destination"><option value="">Select a destination…</option>'+options+'</select></div><div class="travel-plan" id="travel-plan"><span class="subtle">Choose a destination to calculate travel time.</span></div>'+errorBox()+'<div class="modal-actions"><button type="button" class="btn quiet" id="pick-on-map">Pick on map</button><div class="spacer"></div><button type="button" class="btn" id="queue-move" disabled>Add to queue</button><button type="button" class="btn primary" id="move-now" disabled>Execute now</button></div>');
  wireClose();handler('pick-on-map',()=>startMove(ids));
  let plan=null,plannedDestination=null;
  async function loadPlan(){
    const target=$('move-destination').value,epoch=++pathEpoch,box=$('travel-plan');
    plan=null;plannedDestination=null;$('move-now').disabled=true;$('queue-move').disabled=true;
    $('modal-error').textContent='';
    if(!target){box.innerHTML='<span class="subtle">Choose a destination to calculate travel time.</span>';return;}
    box.innerHTML='<span class="subtle">Calculating connected route…</span>';
    try{
      const result=await api('/travel/plan','POST',{sprite_ids:ids,destination_id:target});
      if(epoch!==pathEpoch||modalType!=='move-sprite'||!modal.open)return;
      plan=result;plannedDestination=target;
      box.innerHTML='<div class="line"><strong>Travel time</strong><span class="quest-badge">'+esc(daysText(result.days))+'</span></div>'+result.legs.map(l=>'<div class="path-leg"><strong>'+esc(nodeName(s.map_id,l.from_id))+' → '+esc(nodeName(s.map_id,l.to_id))+'</strong><span>'+esc(daysText(l.days))+'</span></div>').join('')+
        (result.queue_note?'<span class="subtle">'+esc(result.queue_note)+'</span>':'')+
        (result.move_note?'<span class="error">'+esc(result.move_note)+'</span>':'');
      $('move-now').disabled=!result.can_move_now;$('queue-move').disabled=!result.can_queue;
    }catch(e){
      if(epoch!==pathEpoch||modalType!=='move-sprite'||!modal.open)return;
      box.innerHTML='<span class="error">'+esc(e.message)+'</span>';
    }
  }
  $('move-destination').onchange=loadPlan;
  async function execute(queue){
    if(!plan||!plannedDestination||!(queue?plan.can_queue:plan.can_move_now))return;
    const now=$('move-now'),later=$('queue-move'),select=$('move-destination'),picker=$('pick-on-map');now.disabled=later.disabled=select.disabled=picker.disabled=true;
    try{
      const result=await api('/travel/'+(queue?'queue':'move-now'),'POST',{sprite_ids:ids,destination_id:plannedDestination,expected_days:plan.days});
      closeModal();await refresh(true);toast(queue?'Movement added to queue.':(ids.length===1?s.name:ids.length+' sprites')+' arrived. Time advanced '+daysText(result.delta)+'.');
    }catch(e){error(e);now.disabled=!plan.can_move_now;later.disabled=!plan.can_queue;select.disabled=picker.disabled=false;}
  }
  handler('queue-move',()=>execute(true));handler('move-now',()=>execute(false));
  if(dest)await loadPlan();
}
function queueTime(items){
  const remaining=items.filter(q=>typeof q.remaining==='number'&&q.remaining>0);
  const players=remaining.filter(q=>q.role==='player');
  return players.length?Math.min(...players.map(q=>q.remaining)):remaining.length?Math.max(...remaining.map(q=>q.remaining)):0;
}
function renderQueue(){
  if(!host())return;
  const items=queueItems(),invalid=items.some(q=>q.error),delta=queueTime(items);
  const rows=items.map(q=>{
    const m=mapById(q.map_id),progress=q.total?Math.max(0,Math.min(100,q.elapsed/q.total*100)):0;
    return '<div class="queue-row"><img class="sprite-thumb" src="'+esc(q.image)+'" alt=""><div class="queue-row-body"><div class="queue-badges"><strong>'+esc(q.sprite_name)+'</strong>'+spriteLabel(q)+'</div>'+((q.sprite_names||[]).length>1?'<div class="subtle queue-members">'+esc(q.sprite_names.join(', '))+'</div>':'')+'<div class="subtle">'+esc(m?.name||'Map')+' · '+esc(nodeName(q.map_id,q.source_id))+' → '+esc(nodeName(q.map_id,q.destination_id))+'</div><div class="queue-status '+(q.error?'invalid':q.status==='pending'?'pending':'')+'">'+(q.error?esc(q.error):q.status==='in_progress'?'In progress · '+esc(daysText(q.remaining))+' remaining':q.remaining===0?'Pending · already at destination':'Pending · '+esc(daysText(q.remaining)))+'</div>'+(q.status==='in_progress'?'<div class="queue-progress"><span style="width:'+progress+'%"></span></div><span class="subtle">'+esc(q.elapsed+' / '+q.total+' days completed')+'</span>':'')+'</div><button type="button" class="btn danger" data-remove-movement="'+esc(q.id)+'" aria-label="Remove movement for '+esc(q.sprite_name)+'">Remove</button></div>';
  }).join('');
  const hasPlayer=items.some(q=>q.role==='player'&&q.remaining>0);
  showModal('movement-queue',header('Movement queue','Host only · All maps share the campaign clock.')+
    '<div class="queue-summary"><span class="eyebrow">NEXT EXECUTION</span><strong>'+(invalid?'A route is unavailable':items.length?'Advance '+esc(daysText(delta)):'No movements queued')+'</strong><span class="subtle">'+(invalid?'Remove invalid orders or reconnect their routes before executing.':items.length?hasPlayer?'Travel pauses as soon as the next essential journey arrives.':'No player journey is waiting; all NPC journeys finish.':'Queue travel orders from a sprite’s location.')+'</span></div><div class="queue-list">'+(rows||'<div class="empty-list">The movement queue is empty.</div>')+'</div>'+errorBox()+'<div class="modal-actions"><button type="button" class="btn quiet" id="close-queue">Close</button><button type="button" class="btn primary" id="execute-queue" '+(!items.length||invalid?'disabled':'')+'>Execute queue'+(items.length&&!invalid?' · '+esc(daysText(delta)):'')+'</button></div>');
  wireClose();handler('close-queue',closeModal);
  handler('execute-queue',async()=>{const b=$('execute-queue');b.disabled=true;try{const result=await api('/travel/execute','POST');await refresh(true);renderQueue();toast('Time advanced '+daysText(result.delta)+'. '+result.remaining+' movement'+(result.remaining===1?'':'s')+' remaining.');}catch(e){error(e);b.disabled=false;}});
  document.querySelectorAll('[data-remove-movement]').forEach(b=>b.onclick=async()=>{
    const q=queueItems().find(q=>q.id===b.dataset.removeMovement);
    if(q?.status==='in_progress'&&!confirm('Cancel this started journey? All traveling members will return to their last reached node. Elapsed campaign time will not be refunded.'))return;
    b.disabled=true;try{await api('/travel/queue/'+b.dataset.removeMovement,'DELETE');await refresh(true);renderQueue();toast('Movement removed.');}catch(e){error(e);b.disabled=false;}
  });
}
function renderLocationGroupManager(){
  if(!host())return;
  const groups=[...locationGroups()].sort((a,b)=>a.name.localeCompare(b.name));
  const count=id=>(state.maps||[]).reduce((total,m)=>total+m.nodes.filter(n=>n.group_id===id).length,0);
  showModal('location-groups',header('Location groups')+
    '<div class="field"><label for="location-group-name">New group name</label><div class="line"><input id="location-group-name" maxlength="80" placeholder="Country, region…"><button type="button" class="btn primary" id="create-location-group">Create</button></div></div>'+
    '<div class="sprite-list">'+(groups.map(g=>'<div class="sprite-row"><div class="sprite-list-body"><strong>'+esc(g.name)+'</strong><span class="subtle">'+count(g.id)+' locations</span></div><button type="button" class="btn quiet" data-rename-location-group="'+esc(g.id)+'">Rename</button><button type="button" class="btn danger" data-delete-location-group="'+esc(g.id)+'">Delete</button></div>').join('')||'<div class="empty-list">No location groups yet.</div>')+'</div>'+errorBox()+'<div class="modal-actions"><button class="btn primary" type="button" id="done-location-groups">Done</button></div>');
  wireClose();handler('done-location-groups',closeModal);
  handler('create-location-group',async()=>{const b=$('create-location-group');b.disabled=true;try{await api('/location-groups','POST',{name:$('location-group-name').value});await refresh(true);renderLocationGroupManager();}catch(e){error(e);b.disabled=false;}});
  document.querySelectorAll('[data-rename-location-group]').forEach(b=>b.onclick=()=>openLocationGroupRename(b.dataset.renameLocationGroup));
  document.querySelectorAll('[data-delete-location-group]').forEach(b=>b.onclick=async()=>{
    if(!confirm('Delete this group? Its locations will become ungrouped; the locations themselves will remain.'))return;
    b.disabled=true;try{await api('/location-groups/'+b.dataset.deleteLocationGroup,'DELETE');await refresh(true);renderLocationGroupManager();}catch(e){error(e);b.disabled=false;}
  });
}
function openLocationGroupRename(id){
  if(!host())return;
  const g=locationGroups().find(g=>g.id===id);if(!g)return;
  showModal('location-group-rename',header('Rename location group')+
    '<form id="rename-location-group-form" class="tab-content"><div class="field"><label for="rename-location-group-name">Group name</label><input id="rename-location-group-name" required maxlength="80" value="'+esc(g.name)+'"></div>'+errorBox()+'<div class="modal-actions"><button type="button" class="btn quiet" id="cancel-rename-location-group">Cancel</button><button type="submit" class="btn primary">Save name</button></div></form>');
  wireClose();handler('cancel-rename-location-group',renderLocationGroupManager);
  submit('rename-location-group-form',async()=>{await api('/location-groups/'+id,'PATCH',{name:$('rename-location-group-name').value});await refresh(true);renderLocationGroupManager();});
}
function openEditor(mapId,node){
  draftMap=mapId;draft=node;tabIndex=0;newCategory=null;newLocationGroup=null;renderEditor();
}
function syncDraft(){
  if(!$('node-title'))return;
  draft.hidden=!!$('node-hidden').checked;
  const group=$('node-group').value;if(group!=='__new')draft.group_id=group||null;
  draft.title=$('node-title').value;const chosen=$('node-category').value;if(chosen!=='__new')draft.category=chosen;
  draft.tabs[tabIndex].title=$('tab-title').value;draft.tabs[tabIndex].text=$('tab-text').value;
}
function renderEditor(){
  const t=draft.tabs[tabIndex];
  const groups=[...locationGroups()].sort((a,b)=>a.name.localeCompare(b.name));
  const groupOptions=groups.map(g=>'<option value="'+esc(g.id)+'" '+(!newLocationGroup&&draft.group_id===g.id?'selected':'')+'>'+esc(g.name)+'</option>').join('');
  const groupHTML='<div class="field"><label for="node-group">Location group (optional)</label><select id="node-group"><option value="">Ungrouped</option>'+groupOptions+'<option value="__new" '+(newLocationGroup?'selected':'')+'>＋ Create group…</option></select></div>'+
    (newLocationGroup?'<div class="category-creator"><label for="new-location-group-name">New group name</label><input id="new-location-group-name" maxlength="80" value="'+esc(newLocationGroup.name)+'"><div class="line"><button id="cancel-location-group" type="button" class="btn quiet">Cancel</button><button id="save-location-group" type="button" class="btn primary">Create group</button></div></div>':'');
  const options=state.categories.map(c=>'<option value="'+esc(c.id)+'" '+(!newCategory&&c.id===draft.category?'selected':'')+'>'+esc(c.icon+'  '+c.name)+'</option>').join('');
  const catHTML=newCategory?'<div class="category-creator"><label class="field-label" for="new-category-name">New category name</label><input id="new-category-name" maxlength="48" placeholder=" " value="'+esc(newCategory.name)+'"><span class="field-label">Marker icon</span><div class="icon-choice">'+ICONS.map(i=>'<button type="button" data-icon="'+esc(i)+'" class="choice '+(newCategory.icon===i?'selected':'')+'" aria-label="Icon '+esc(i)+'">'+esc(i)+'</button>').join('')+'</div><span class="field-label">Marker color</span><div class="color-choice">'+COLORS.map(c=>'<button type="button" class="choice '+(newCategory.color===c?'selected':'')+'" data-color="'+esc(c)+'" style="background:'+esc(c)+'" aria-label="Color '+esc(c)+'"></button>').join('')+'</div><div class="line"><button id="cancel-category" type="button" class="btn quiet">Cancel</button><button id="save-category" type="button" class="btn primary">Create category</button></div></div>':'';
  showModal('node-edit',header(draft.id?'Edit location':'Add location','Create a location and organize its details into tabs.')+
    '<form id="node-form" class="tab-content"><div class="field-grid"><div class="field"><label for="node-title">Location name</label><input id="node-title" required maxlength="100" value="'+esc(draft.title)+'" placeholder=" "></div><div class="field"><label for="node-category">Category</label><select id="node-category">'+options+'<option value="__new" '+(newCategory?'selected':'')+'>＋ Create category…</option></select></div></div>'+catHTML+groupHTML+'<label class="check-line visibility-setting"><input id="node-hidden" type="checkbox" '+(draft.hidden?'checked':'')+'>'+hiddenEye()+'<span>Hide from players</span></label>'+
    '<div class="tabbar" role="tablist">'+draft.tabs.map((t,i)=>'<button type="button" class="tab '+(i===tabIndex?'active':'')+'" data-edittab="'+i+'" title="'+esc(t.title)+'">'+esc(t.title||'Untitled')+'</button>').join('')+'<button type="button" id="add-tab" class="tab plus" title="Add a tab" aria-label="Add a tab" '+(draft.tabs.length>=30?'disabled':'')+'>＋</button></div>'+
    '<div class="field"><label for="tab-title">Tab title</label><div class="line"><input id="tab-title" maxlength="60" required value="'+esc(t.title)+'">'+(draft.tabs.length>1?'<button type="button" id="remove-tab" class="btn danger" title="Delete this tab">Remove</button>':'')+'</div></div><div class="field"><label for="tab-text">Description</label><textarea id="tab-text" maxlength="12000" rows="6" placeholder=" ">'+esc(t.text)+'</textarea></div>'+errorBox()+'<div class="modal-actions">'+(draft.id?'<button type="button" id="delete-node" class="btn danger">Delete</button><button type="button" id="move-node" class="btn quiet">Move pin</button>':'')+'<div class="spacer"></div><button type="submit" class="btn primary">'+(draft.id?'Save changes':'Add location')+'</button></div></form>');
  wireClose();
  $('node-group').onchange=()=>{syncDraft();if($('node-group').value==='__new'){newLocationGroup={name:''};renderEditor();$('new-location-group-name').focus();}else{newLocationGroup=null;renderEditor();}};
  if(newLocationGroup){
    $('new-location-group-name').oninput=()=>{newLocationGroup.name=$('new-location-group-name').value;};
    handler('cancel-location-group',()=>{syncDraft();newLocationGroup=null;renderEditor();});
    handler('save-location-group',async()=>{
      syncDraft();const b=$('save-location-group');b.disabled=true;
      try{const group=await api('/location-groups','POST',{name:$('new-location-group-name').value});await refresh(true);draft.group_id=group.id;newLocationGroup=null;renderEditor();toast('Group created. Save the location to assign it.');}
      catch(e){error(e);b.disabled=false;}
    });
  }
  $('node-category').onchange=()=>{syncDraft();if($('node-category').value==='__new'){newCategory={name:'',icon:ICONS[0],color:COLORS[0]};renderEditor();}else{newCategory=null;renderEditor();}};
  $('tab-title').oninput=()=>{const b=document.querySelector('[data-edittab="'+tabIndex+'"]');if(b)b.textContent=$('tab-title').value||'Untitled';};
  document.querySelectorAll('[data-edittab]').forEach(b=>b.onclick=()=>{syncDraft();tabIndex=Number(b.dataset.edittab);renderEditor();});
  handler('add-tab',()=>{syncDraft();draft.tabs.push({title:'New tab',text:''});tabIndex=draft.tabs.length-1;renderEditor();$('tab-title').focus();$('tab-title').select();});
  handler('remove-tab',()=>{syncDraft();if(draft.tabs[tabIndex].text&&!confirm('Remove this tab and its text?'))return;draft.tabs.splice(tabIndex,1);tabIndex=Math.max(0,tabIndex-1);renderEditor();});
  if(newCategory){
    $('new-category-name').oninput=()=>{newCategory.name=$('new-category-name').value;};
    document.querySelectorAll('[data-icon]').forEach(b=>b.onclick=()=>{syncDraft();newCategory.icon=b.dataset.icon;renderEditor();});
    document.querySelectorAll('[data-color]').forEach(b=>b.onclick=()=>{syncDraft();newCategory.color=b.dataset.color;renderEditor();});
    handler('cancel-category',()=>{syncDraft();newCategory=null;renderEditor();});
    handler('save-category',async()=>{syncDraft();try{const c=await api('/categories','POST',newCategory);await refresh(true);draft.category=c.id;newCategory=null;renderEditor();toast('Category created.');}catch(e){error(e);}});
  }
  handler('delete-node',async()=>{if(!confirm('Delete this location and all its tabs?'))return;try{await api('/maps/'+draftMap+'/nodes/'+draft.id,'DELETE');closeModal();await refresh(true);toast('Location deleted.');}catch(e){error(e);}});
  handler('move-node',()=>{
    syncDraft();
    const saved=nodeById(draftMap,draft.id);
    if(!host()||!saved||activeMap()?.id!==draftMap)return;
    if(newCategory||newLocationGroup||draft.title!==saved.title||draft.category!==saved.category||(draft.group_id||null)!==(saved.group_id||null)||!!draft.hidden!==!!saved.hidden||JSON.stringify(draft.tabs)!==JSON.stringify(saved.tabs)){
      toast('Save your location details before moving the pin.');return;
    }
    moveDraft={map:draftMap,id:saved.id,saving:false};
    closeModal();editMode=true;routeMode=false;routeFrom=null;travelSelection=null;questPreview=false;renderMap();
  });
  submit('node-form',async()=>{
    syncDraft();if(newCategory||newLocationGroup)throw new Error('Create or cancel the new category or group before saving.');
    if(draft.tabs.some(t=>!t.title.trim()))throw new Error('Every tab needs a title.');
    const base='/maps/'+draftMap+'/nodes';await api(base+(draft.id?'/'+draft.id:''),draft.id?'PUT':'POST',draft);
    closeModal();moveDraft=null;await refresh(true);toast('Location saved.');
  });
}
$('side-chat-tab').onclick=()=>setSideTab('chat');
$('side-quests-tab').onclick=()=>setSideTab('quests');
$('new-quest').onclick=()=>openQuestEditor();
$('edit-quest').onclick=()=>{const q=selectedQuest();if(q)openQuestEditor(q);};
$('quest-list').onclick=e=>{const b=e.target.closest('[data-quest]');if(b)openQuest(b.dataset.quest);};
$('back-quests').onclick=closeQuest;
$('quest-details-tab').onclick=()=>setQuestTab('details');
$('quest-chat-tab').onclick=()=>setQuestTab('chat');
$('return-map').onclick=()=>{questPreview=false;routeMode=false;routeFrom=null;travelSelection=null;renderSidebar();renderMap();};
$('change-time').onclick=openDayModal;
$('dismiss-day-notice').onclick=()=>{$('day-notice').hidden=true;clearTimeout(dayNoticeTimer);};
$('quest-chat-form').onsubmit=async e=>{
  e.preventDefault();const q=selectedQuest(),input=$('quest-chat-input'),text=input.value.trim();
  if(!q||!text||!questChatOpen()||!state?.me)return;
  const btn=e.currentTarget.querySelector('button');btn.disabled=true;
  try{await api('/quests/'+q.id+'/messages','POST',{text,sprite_id:$('quest-chat-sender').value||null});if(selectedQuestId===q.id&&input.value.trim()===text)input.value='';await refresh(true);if(questChatOpen()){await pollQuestChat();$('quest-messages').scrollTop=$('quest-messages').scrollHeight;}}
  catch(e){toast(e.message);if(e.status===404||e.status===403)refresh(true);}
  finally{btn.disabled=false;if(questChatOpen())input.focus();}
};
$('quest-chat-input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('quest-chat-form').requestSubmit();}};
$('profile-btn').onclick=()=>openProfile(!state?.me);
$('host-btn').onclick=openHost;
$('new-session').onclick=openNewSession;
$('upload-map').onclick=openUpload;
$('jump-active-chat').onclick=jumpToActiveChat;
$('search').oninput=()=>{$('nodes').scrollTop=0;renderNodes();};
$('location-groups-btn').onclick=renderLocationGroupManager;
$('global-search-btn').onclick=openGlobalSearch;
$('toggle-node-labels').onclick=toggleNodeLabels;
$('toggle-categories').onclick=()=>setCategoryMenu($('category-menu').hidden);
$('close-categories').onclick=()=>{setCategoryMenu(false);$('toggle-categories').focus();};
$('show-all-categories').onclick=()=>{hiddenCategories.clear();saveCategoryFilter();};
$('hide-all-categories').onclick=()=>{hiddenCategories=new Set((state?.categories||[]).map(c=>c.id));saveCategoryFilter();};
document.addEventListener?.('click',e=>{if(!$('category-menu').hidden&&!e.target.closest('#category-visibility'))setCategoryMenu(false);});
document.addEventListener?.('keydown',e=>{if(e.key==='Escape'&&!$('category-menu').hidden){setCategoryMenu(false);$('toggle-categories').focus();}});
$('edit-mode').onclick=()=>{editMode=!editMode;moveDraft=null;routeMode=false;routeFrom=null;travelSelection=null;renderMap();};
$('route-mode').onclick=()=>{routeMode=!routeMode;routeFrom=null;moveDraft=null;renderMap();};
$('cancel-travel').onclick=()=>{travelSelection=null;renderMap();};
$('manage-sprites').onclick=renderSpriteManager;
$('open-queue').onclick=renderQueue;
$('route-labels').onclick=e=>{if(moveDraft)return;const b=e.target.closest('[data-route]');if(!b||!host()||!editMode)return;const r=routesFor(displayMap()?.id).find(r=>r.id===b.dataset.route);if(r){routeFrom=null;openRouteEditor(r.map_id,r.a,r.b);}};
$('sprite-layer').onclick=e=>{
  if(moveDraft)return;
  const b=e.target.closest('[data-sprite]');if(!b)return;const s=spriteById(b.dataset.sprite);if(!s)return;
  if(host()&&s.map_id===activeMap()?.id){
    if(editMode&&routeMode&&!s.in_transit){pickRouteNode(s.map_id,s.node_id);return;}
    if(editMode){openSpriteEditor(s.map_id,s);return;}
    if(travelSelection&&!s.in_transit){openMoveDialog(travelSelection,s.node_id);return;}
    openSpriteDetails(s.id);
  }else openSpriteDetails(s.id);
};
$('sessions').onclick=async e=>{const rename=e.target.closest('[data-rename-session]');if(rename&&host()){openRenameSession(rename.dataset.renameSession);return;}const b=e.target.closest('[data-session]');if(!b||!host())return;questPreview=false;try{await api('/sessions/'+b.dataset.session+'/activate','POST');await refresh(true);toast('Session switched.');}catch(e){toast(e.message);}};
$('map-list').onclick=async e=>{const b=e.target.closest('[data-map]');if(!b||!host())return;questPreview=false;try{await api('/sessions/'+session().id+'/map','PUT',{map_id:b.dataset.map});await refresh(true);toast('Map selected.');}catch(e){toast(e.message);}};
$('nodes').onclick=e=>{const b=e.target.closest('[data-node]');if(b)openNode(b.dataset.node);};
$('markers').onclick=e=>{const b=e.target.closest('[data-marker]');if(b)openNode(b.dataset.marker);};
$('chat-form').onsubmit=async e=>{e.preventDefault();const input=$('chat-input'),text=input.value.trim();if(!text||!state?.me)return;const btn=e.currentTarget.querySelector('button');btn.disabled=true;try{await api('/messages','POST',{session_id:state.active_session,text,sprite_id:$('chat-sender').value||null});if(input.value.trim()===text)input.value='';await refresh(true);jumpToActiveChat();}catch(e){toast(e.message);if(e.status===403)refresh(true);}finally{btn.disabled=false; input.focus();}};
$('chat-input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('chat-form').requestSubmit();}};
$('zoom-in').onclick=()=>zoom(1.25);$('zoom-out').onclick=()=>zoom(.8);
$('fit').onclick=()=>{viewport.zoom=1;viewport.panX=0;viewport.panY=0;layoutMap();};
const view=$('map-viewport');let drag=null;
view.addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY<0?1.12:1/1.12);},{passive:false});
view.addEventListener('pointerdown',e=>{
  if(e.target.closest('.zoom-controls')||(!moveDraft&&e.target.closest('.marker,.map-sprite,.route-duration'))||moveDraft?.saving)return;
  if(e.button!==0&&e.button!==1)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,px:viewport.panX,py:viewport.panY,moved:false,button:e.button};view.setPointerCapture(e.pointerId);
});
view.addEventListener('pointermove',e=>{if(!drag||drag.id!==e.pointerId)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.hypot(dx,dy)>5)drag.moved=true;if(drag.moved){view.classList.add('dragging');viewport.panX=drag.px+dx;viewport.panY=drag.py+dy;layoutMap();}});
view.addEventListener('pointerup',async e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const p=drag;drag=null;view.classList.remove('dragging');
  if(p.moved||p.button!==0||!editMode||routeMode||!host())return;
  const m=displayMap(),r=$('map-layer').getBoundingClientRect();const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
  if(!m||!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>1||y<0||y>1)return;
  if(moveDraft){
    const pending=moveDraft;
    if(pending.map!==m.id||pending.saving)return;
    const node=nodeById(pending.map,pending.id);
    if(!node){moveDraft=null;renderMap();toast('Location no longer exists.');return;}
    pending.saving=true;renderMap();
    try{
      await api('/maps/'+pending.map+'/nodes/'+pending.id,'PUT',{...node,x,y});
      if(moveDraft===pending)moveDraft=null;
      await refresh(true);toast('Pin moved.');
    }catch(e){
      pending.saving=false;toast(e.message);
    }finally{renderMap();}
  }
  else openEditor(m.id,{title:'',category:state.categories[0].id,x,y,tabs:[{title:'Overview',text:''}]});
});
view.addEventListener('pointercancel',()=>{drag=null;view.classList.remove('dragging');});
new ResizeObserver(layoutMap).observe(view);
refresh();setInterval(()=>{refresh();if(questChatOpen()&&questChatLoadedId===null)pollQuestChat();},1300);

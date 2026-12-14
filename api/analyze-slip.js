import { failure } from '../src/server/http.js';
import { ROUTES } from '../src/server/catalog.js';
import { fetchJSON } from '../src/data/fetch.js';
import { liveEvents } from '../src/server/scores.js';
import { readSiteHistory } from '../src/server/site-history.js';
import { buildMatchAnalysis } from '../src/server/match-analysis.js';
import { loadRecentPlayerMatches } from '../src/server/recent-player-matches.js';
import { buildPlayerForm } from '../src/server/player-form.js';
import { loadEkstraklasaHistory } from '../src/server/ekstraklasa-history.js';

export const config = { api: { bodyParser: { sizeLimit: '5mb' } } };
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const LABELS = {'basketball/nba':'NBA','hockey/nhl':'NHL','soccer/eng.1':'Premier League','soccer/esp.1':'La Liga','soccer/ger.1':'Bundesliga','soccer/ita.1':'Serie A','soccer/fra.1':'Ligue 1','soccer/uefa.champions':'Liga Mistrzów','soccer/usa.1':'MLS','soccer/pol.1':'Ekstraklasa','tennis/atp':'ATP','tennis/wta':'WTA'};
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').replace(/\b(fc|cf|sc|afc|club|vs|versus|at)\b/g,'').replace(/\s+/g,' ').trim();
const closeName = (a,b) => { const x=normalize(a),y=normalize(b); return Boolean(x&&y&&(x===y||x.includes(y)||y.includes(x))); };
const isoDate = value => { if(!value)return null; const d=new Date(value); return Number.isFinite(+d)?d.toISOString().slice(0,10):null; };
const dayKey = value => { const d=isoDate(value); return d?d.replaceAll('-',''):null; };
const sourceUrl = route => 'https://site.api.espn.com/apis/site/v2/sports/'+route+'/scoreboard';
const score = value => Number.isFinite(value)?Number(value.toFixed(2)):null;
function sportKey(raw){
 const s=normalize(raw);
 if(/nba|basketball|koszyk/.test(s))return 'nba';
 if(/nhl|hockey|hokej/.test(s))return 'nhl';
 if(/tennis|tenis|atp|wta/.test(s))return 'tennis';
 if(/football|soccer|pilk|ekstraklasa|premier|la liga|bundesliga|serie a|ligue/.test(s))return 'football';
 if(/cs2|counter strike/.test(s))return 'cs2';
 return null;
}
async function readSlip(image,mimeType){
 const key=process.env.GEMINI_API_KEY;
 if(!key)throw Object.assign(new Error('Brak GEMINI_API_KEY. Dodaj klucz Gemini w Vercel → Settings → Environment Variables i wykonaj redeploy.'),{status:503});
 const model=process.env.GEMINI_VISION_MODEL||'gemini-3.8-flash';
 const prompt='Jesteś dokładnym czytnikiem kuponów bukmacherskich. Odczytaj WSZYSTKIE widoczne pozycje, każdą jako osobny obiekt. Nie analizuj sportowo i nie wymyślaj danych. Zwróć wyłącznie JSON: {"readable":true,"selections":[{"sport":"nba|football|nhl|tennis|cs2","league":"nazwa ligi lub null","event":"dokładne nazwy obu stron","homeTeam":"gospodarz lub pierwszy zawodnik","awayTeam":"gość lub drugi zawodnik","eventDate":"YYYY-MM-DD lub null","market":"dokładna nazwa rynku","pick":"dokładny typ","player":"imię i nazwisko lub null","line":number|null,"direction":"over|under|home|away|draw|other","odds":"kurs jako tekst lub null"}]}. Zachowaj dokładną linię, znak handicapu i kurs. Datę odczytaj z kuponu; jeśli nie ma jej na obrazie, ustaw null. Nie zamieniaj rynku zawodnika na rynek meczu ani odwrotnie. Nie pomijaj pozycji. Jeśli zdjęcie jest nieczytelne, ustaw readable:false i selections:[].';
 const response=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent',{method:'POST',headers:{'Content-Type':'application/json','x-goog-api-key':key},body:JSON.stringify({
  contents:[{role:'user',parts:[{text:prompt},{inlineData:{mimeType:mimeType,data:image}}]}],
  generationConfig:{temperature:0,responseMimeType:'application/json',maxOutputTokens:4096}
 })});
 const body=await response.json().catch(()=>({}));
 if(!response.ok){
  const detail=body?.error?.message||'Nie udało się odczytać zdjęcia przez Gemini.';
  if(response.status===429)throw Object.assign(new Error('Gemini nie ma obecnie dostępnego limitu dla tego projektu (HTTP 429). Analiza nie zostanie wykonana, dopóki limit API nie zostanie odnowiony lub billing projektu Google nie zostanie uzupełniony. Szczegóły: '+detail),{status:429});
  if(response.status===403)throw Object.assign(new Error('Gemini odrzucił żądanie (HTTP 403). Sprawdź uprawnienia klucza i włączone Gemini API. '+detail),{status:503});
  if(response.status===404)throw Object.assign(new Error('Wybrany model Gemini nie jest dostępny dla tego klucza: '+model+'. Ustaw poprawny GEMINI_VISION_MODEL. '+detail),{status:503});
  throw Object.assign(new Error('Gemini API zwróciło błąd HTTP '+response.status+': '+detail),{status:response.status>=500?503:502});
 }
 const raw=body.candidates?.[0]?.content?.parts?.map(part=>part.text||'').join('').trim()||'';
 const cleaned=raw.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 let parsed;
 try{parsed=JSON.parse(cleaned);}catch{throw Object.assign(new Error('Gemini nie zwrócił poprawnego JSON-u z odczytem kuponu. Spróbuj wyraźniejszego zdjęcia.'),{status:502});}
 if(!parsed||!Array.isArray(parsed.selections))throw Object.assign(new Error('Gemini zwrócił niekompletny odczyt kuponu. Spróbuj wyraźniejszego zdjęcia.'),{status:502});
 return parsed;
}
function routesFor(sport,league){
 const routes=ROUTES[sport]||[], wanted=normalize(league);
 if(!wanted)return routes;
 const found=routes.filter(route=>closeName(LABELS[route]||route,wanted)||closeName(route.split('/').at(-1),wanted));
 return found.length?found:routes;
}
async function findFixture(item){
 const sport=sportKey(item.sport), date=isoDate(item.eventDate);
 if(!sport||sport==='cs2')return {status:'unsupported',reason:sport==='cs2'?'Brak zweryfikowanego, darmowego źródła danych CS2.':'Nie rozpoznano dyscypliny.'};
 if(!date)return {status:'unmatched',reason:'Nie odczytano daty wydarzenia. Nie dopasowujemy meczu na podstawie samej nazwy.'};
 const routes=routesFor(sport,item.league), found=[];
 await Promise.all(routes.map(async route=>{
  try{
   if(route==='soccer/pol.1'){
    const history=await loadEkstraklasaHistory();
    for(const row of history.events||[])if(isoDate(row.startTime)===date&&((item.homeTeam&&item.awayTeam&&((closeName(item.homeTeam,row.home)&&closeName(item.awayTeam,row.away))||(closeName(item.homeTeam,row.away)&&closeName(item.awayTeam,row.home))))||closeName(item.event,row.home+' '+row.away)||closeName(item.event,row.away+' '+row.home)))found.push({sport,route,id:row.sourceEventId,homeId:row.homeId,awayId:row.awayId,home:row.home,away:row.away,startTime:row.startTime,fixtureId:row.id});
    return;
   }
   const data=await fetchJSON(sourceUrl(route)+'?dates='+dayKey(date)+'&limit=1000',{timeoutMs:6500,retries:1});
   for(const row of liveEvents(data,{sport,route,date})){
    if((item.homeTeam&&item.awayTeam&&((closeName(item.homeTeam,row.home)&&closeName(item.awayTeam,row.away))||(closeName(item.homeTeam,row.away)&&closeName(item.awayTeam,row.home))))||closeName(item.event,row.home+' '+row.away)||closeName(item.event,row.away+' '+row.home))found.push({sport,route,id:row.sourceEventId||String(row.id).split(':').at(-1),homeId:row.homeId,awayId:row.awayId,home:row.home,away:row.away,startTime:row.startTime||row.date,fixtureId:row.id});
   }
  }catch{/* Niedostępność źródła nie oznacza braku wydarzenia. */}
 }));
 const unique=[...new Map(found.map(row=>[row.route+':'+row.id,row])).values()];
 if(unique.length!==1)return {status:unique.length?'ambiguous':'unmatched',reason:unique.length?'Znaleziono kilka pasujących wydarzeń. Doprecyzuj ligę lub datę.':'Nie znaleziono dokładnego wydarzenia w obsługiwanych źródłach dla wskazanej daty.'};
 return {status:'matched',fixture:unique[0]};
}
function factsFor(analysis,fixture){
 const result=[], sides=[['Gospodarze',analysis.home],['Goście',analysis.away]];
 for(const [label,form] of sides){
  if(!form?.sample){result.push(label+': brak wystarczającej historii.');continue;}
  result.push(label+': '+form.wins+' zwycięstw, '+form.draws+' remisów, '+form.losses+' porażek w '+form.sample+' ostatnich dostępnych meczach.');
  result.push('Średnio '+score(form.averageFor)+' zdobytych i '+score(form.averageAgainst)+' straconych; średnia różnica: '+score(form.averageMargin)+'.');
  result.push('Podział dom/wyjazd: '+(form.splits?.home?.sample||0)+' / '+(form.splits?.away?.sample||0)+' meczów. Odpoczynek od ostatniego zapisanego meczu: '+(form.restDays??'brak')+' dni.');
  if(form.recent?.length)result.push('Ostatnie wyniki: '+form.recent.slice(0,5).map(row=>(row.date||'').slice(0,10)+' vs '+(row.opponent||'rywal')+' '+row.scoreFor+':'+row.scoreAgainst+' ('+row.outcome+')').join('; ')+'.');
 }
 if(analysis.headToHead?.sample)result.push('H2H: '+analysis.headToHead.homeWins+' zwycięstw gospodarzy, '+analysis.headToHead.draws+' remisów, '+analysis.headToHead.awayWins+' zwycięstw gości w '+analysis.headToHead.sample+' spotkaniach.');
 else result.push('H2H: brak wystarczających bezpośrednich spotkań.');
 return result;
}
function scoreSelection(item,fixture,facts){
 if(!facts||!facts.home?.sample||!facts.away?.sample)return {score:null,risk:'nieocenione',positives:[],negatives:['Brak wystarczającej historii obu drużyn w zapisanych danych.'],reason:'Nie ma podstaw do oceny tego typu.',evidence:[],dataStatus:'insufficient_history'};
 const marketText=normalize(item.market+' '+item.pick);
 const totalLine=item.line!==null&&item.line!==undefined&&item.line!==''&&Number.isFinite(Number(item.line))?Number(item.line):null;
 if(/handicap|spread|asian handicap|handicap azjatycki/.test(marketText)){
  const signedText=(String(item.pick||'')+' '+String(item.market||'')).match(/([+-]\s*\d+(?:[.,]\d+)?)/);
  const signedLine=signedText?Number(signedText[1].replace(/\s/g,'').replace(',','.')):(totalLine!==null&&totalLine<0?totalLine:null);
  const side=item.direction==='away'||closeName(item.pick,fixture.away)?'away':item.direction==='home'||closeName(item.pick,fixture.home)?'home':null;
  if(signedLine===null||!side)return {score:null,risk:'nieocenione',positives:[],negatives:['Nie udało się potwierdzić znaku handicapu lub wybranej strony z kuponu.'],reason:'Nie oceniamy handicapu bez dokładnej linii ze znakiem i wskazanej drużyny.',evidence:factsFor(facts,fixture),dataStatus:'handicap_line_unclear'};
  const rows=(side==='home'?facts.home.recent:facts.away.recent)||[];
  const observations=rows.filter(row=>Number.isFinite(row.scoreFor)&&Number.isFinite(row.scoreAgainst)).map(row=>({date:row.date,margin:row.scoreFor-row.scoreAgainst,adjusted:row.scoreFor-row.scoreAgainst+signedLine}));
  if(observations.length<8)return {score:null,risk:'nieocenione',positives:['Dostępnych jest '+observations.length+' wcześniejszych wyników dla wybranej drużyny.'],negatives:['Do oceny handicapu potrzeba co najmniej 8 potwierdzonych spotkań.'],reason:'Próba jest zbyt mała.',evidence:observations.map(row=>row.date.slice(0,10)+': różnica '+row.margin),dataStatus:'short_handicap_sample'};
  const covers=observations.filter(row=>row.adjusted>0).length,pushes=observations.filter(row=>row.adjusted===0).length,rate=covers/observations.length;
  const rating=rate>=.8?7:rate>=.7?6:rate>=.6?5:rate>=.5?4:3;
  return {score:rating,risk:rating>=6?'umiarkowane':'wysokie',
   positives:['Handicap '+signedLine+': pokryty w '+covers+'/'+observations.length+' wcześniejszych meczach; '+pushes+' zwrotów/pushów przy tej linii.','Ostatnie różnice punktów/bramek: '+observations.slice(0,10).map(row=>row.margin).join(', ')+'.'],
   negatives:['Porównanie dotyczy historii wybranej drużyny, a nie pełnego modelu siły przeciwnika.','Nie uwzględnia zmian składu, taktyki ani konkretnego matchupu.'],
   reason:'Dokładny handicap został przeliczony na wcześniejsze różnice wyników. Częstość historyczna nie jest prawdopodobieństwem przyszłego pokrycia.',
   evidence:observations.slice(0,10).map(row=>row.date.slice(0,10)+': różnica '+row.margin+', po handicapie '+row.adjusted),dataStatus:'historical_exact_handicap'};
 }
 const totalDirection=item.direction==='over'||/\bover\b|powyzej/.test(marketText)?'over':item.direction==='under'||/\bunder\b|ponizej/.test(marketText)?'under':null;
 if(totalLine!==null&&totalDirection&&/total|over under|suma meczu|liczba goli|total goals|total points/.test(normalize(item.market))&&!/team total|team points|team goals|player total|player points|player goals|suma druzyny|druzyny total/.test(normalize(item.market))){
  const rows=new Map([...(facts.home.recent||[]),...(facts.away.recent||[])].filter(row=>Number.isFinite(row.scoreFor)&&Number.isFinite(row.scoreAgainst))
   .map(row=>[row.id,{date:row.date,total:row.scoreFor+row.scoreAgainst,scoreFor:row.scoreFor,scoreAgainst:row.scoreAgainst}]));
  const sample=[...rows.values()].sort((a,b)=>b.date.localeCompare(a.date));
  if(sample.length<8)return {score:null,risk:'nieocenione',positives:['Dostępnych jest '+sample.length+' różnych wcześniejszych wyników do porównania z linią '+totalLine+'.'],negatives:['Do oceny dokładnej linii wymagane jest co najmniej 8 potwierdzonych spotkań.'],reason:'Próba jest zbyt mała, aby wystawić ocenę rynku sumy.',evidence:sample.map(row=>row.date.slice(0,10)+': '+row.total+' (wynik '+row.scoreFor+':'+row.scoreAgainst+')'),dataStatus:'short_total_sample'};
  const values=sample.map(row=>row.total),hits=values.filter(value=>totalDirection==='over'?value>totalLine:value<totalLine).length;
  const avg=values.reduce((sum,value)=>sum+value,0)/values.length,last5=values.slice(0,5),last5Avg=last5.reduce((sum,value)=>sum+value,0)/last5.length;
  const sorted=[...values].sort((a,b)=>a-b),median=sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2;
  const rate=hits/values.length,rating=rate>=.8?7:rate>=.7?6:rate>=.6?5:rate>=.5?4:3;
  const positives=['Linia '+totalDirection+' '+totalLine+': spełniona w '+hits+'/'+values.length+' wcześniejszych spotkaniach.','Średnia suma: '+score(avg)+', mediana: '+score(median)+', średnia ostatnich 5: '+score(last5Avg)+'.'];
  const negatives=['Ostatnie sumy: '+values.slice(0,10).join(', ')+'.','Historia nie uwzględnia automatycznie zmian składu, tempa, taktyki ani konkretnego matchupu.'];
  return {score:rating,risk:rating>=6?'umiarkowane':'wysokie',positives,negatives,reason:'Porównano dokładną linię z rzeczywistymi sumami z wcześniejszych meczów. Częstość historyczna nie jest prawdopodobieństwem przyszłego wyniku.',
   evidence:sample.slice(0,10).map(row=>row.date.slice(0,10)+': '+row.total+' (wynik '+row.scoreFor+':'+row.scoreAgainst+')'),dataStatus:'historical_exact_total_line'};
 }
 if(!/moneyline|match winner|winner|match result|1x2|zwyciestwo|zwyciezca|wynik meczu/.test(marketText))return {score:null,risk:'nieocenione',positives:[],negatives:['Dostępna historia drużyn nie wystarcza do oceny tego konkretnego rynku (np. handicapu lub sumy).'],reason:'Nie przenosimy bilansu zwycięstw na inny rynek. Do oceny potrzebne są dane odpowiadające dokładnie tej linii i zasadom rozliczenia.',evidence:factsFor(facts,fixture),dataStatus:'market_not_supported'};
 const h=facts.home,a=facts.away,pick=normalize(item.pick),direction=item.direction,homePick=closeName(item.pick,fixture.home)||item.direction==='home'||/\b(home|gospodarze)\b/.test(pick),awayPick=closeName(item.pick,fixture.away)||item.direction==='away'||/\b(away|goscie)\b/.test(pick);
 let positives=[],negatives=[],rating=null;
 if(h.sample<5||a.sample<5)return {score:null,risk:'nieocenione',positives:['Dostępna próba: '+fixture.home+' '+h.sample+' meczów; '+fixture.away+' '+a.sample+' meczów.'],negatives:['Co najmniej 5 potwierdzonych spotkań na każdą stronę jest wymagane do oceny zwycięzcy.'],reason:'Próba historyczna jest zbyt mała do wystawienia oceny.',evidence:factsFor(facts,fixture),dataStatus:'short_team_sample'};
 if(direction==='draw'||/\b(draw|remis|x)\b/.test(pick)){
  const combined=(h.draws+a.draws)/(h.sample+a.sample);
  positives.push(fixture.home+': '+h.draws+' remisów w '+h.sample+' meczach; '+fixture.away+': '+a.draws+' remisów w '+a.sample+' meczach.');
  negatives.push('Drużyny mają również zwycięstwa i porażki: '+fixture.home+' '+h.wins+'/'+h.losses+', '+fixture.away+' '+a.wins+'/'+a.losses+'.');
  rating=combined>=.35?6:combined>=.25?5:3;
 }else if(homePick){
  const diff=(h.wins-h.losses)-(a.wins-a.losses);
  positives.push(fixture.home+': '+h.wins+' zwycięstw i '+h.losses+' porażek w '+h.sample+' meczach.');
  negatives.push(fixture.away+': '+a.wins+' zwycięstw i '+a.losses+' porażek w '+a.sample+' meczach.');
  if(h.averageMargin!==null&&a.averageMargin!==null)(h.averageMargin>a.averageMargin?positives:negatives).push('Średnia różnica zdobyczy i strat: '+fixture.home+' '+score(h.averageMargin),fixture.away+' '+score(a.averageMargin)+'.');
  rating=diff>=4?7:diff>=2?6:diff>=0?5:3;
 }else if(awayPick){
  const diff=(a.wins-a.losses)-(h.wins-h.losses);
  positives.push(fixture.away+': '+a.wins+' zwycięstw i '+a.losses+' porażek w '+a.sample+' meczach.');
  negatives.push(fixture.home+': '+h.wins+' zwycięstw i '+h.losses+' porażek w '+h.sample+' meczach.');
  if(h.averageMargin!==null&&a.averageMargin!==null)(a.averageMargin>h.averageMargin?positives:negatives).push('Średnia różnica zdobyczy i strat: '+fixture.away+' '+score(a.averageMargin)+', '+fixture.home+' '+score(h.averageMargin)+'.');
  rating=diff>=4?7:diff>=2?6:diff>=0?5:3;
 }else{
  positives.push('Dostępna jest historia obu drużyn: '+h.sample+' meczów gospodarzy i '+a.sample+' gości.');
  negatives.push('Dane historyczne nie potwierdzają dokładnej linii ani rynku wskazanego na kuponie.');
 }
 positives.push('Punkt odcięcia: '+facts.cutoff+'; uwzględniono wyniki dostępne przed tą chwilą.');
 negatives.push('Brak automatycznej weryfikacji taktyki, składów i zmian kursu dla tego rynku.');
 return {score:rating,risk:rating===null?'nieocenione':rating>=6?'umiarkowane':'wysokie',positives,negatives,
  reason:rating===null?'Nie da się uczciwie ocenić dokładnego rynku na podstawie dostępnej historii.':'Ocena opisuje wyłącznie przewagę historyczną, a nie prawdopodobieństwo wygranej.',
  evidence:factsFor(facts,fixture),dataStatus:'historical_team_data_only'};
}
async function analyzePlayerItem(item,fixture){
 const summary=await fetchJSON('https://site.api.espn.com/apis/site/v2/sports/'+fixture.route+'/summary?event='+encodeURIComponent(fixture.id),{timeoutMs:6500,retries:1});
 const teamRosters=await Promise.all([fixture.homeId,fixture.awayId].map(async teamId=>{
  try{return {teamId,data:await fetchJSON('https://site.api.espn.com/apis/site/v2/sports/'+fixture.route+'/teams/'+encodeURIComponent(teamId)+'/roster',{timeoutMs:6500,retries:1})};}
  catch{return {teamId,data:null};}
 }));
 const groups=[...(summary.rosters||[]),...(summary.boxscore?.players||[])];
 const matches=[];
 const visitRoster=(node,teamId)=>{
  if(Array.isArray(node)){for(const child of node)visitRoster(child,teamId);return;}
  if(!node||typeof node!=='object')return;
  const athlete=node.athlete||node;
  const name=athlete.displayName||athlete.fullName||athlete.name;
  if(athlete.id&&name&&closeName(name,item.player))matches.push({id:String(athlete.id),teamId,name});
  for(const [key,value] of Object.entries(node))if(key!=='athlete')visitRoster(value,teamId);
 };
 for(const roster of teamRosters)if(roster.data)visitRoster(roster.data.athletes||roster.data.roster||roster.data,roster.teamId);
 for(const group of groups){
  const teamId=String(group.team?.id||'');
  const rows=[...(group.roster||[]),...(group.statistics||[]).flatMap(category=>category.athletes||[])];
  for(const row of rows){
   const athlete=row.athlete||row;
   if(athlete.id&&closeName(athlete.displayName,item.player))matches.push({id:String(athlete.id),teamId,name:athlete.displayName});
  }
 }
 const unique=[...new Map(matches.map(row=>[row.id,row])).values()];
 if(unique.length!==1)return {score:null,risk:'nieocenione',positives:[],negatives:['Nie udało się jednoznacznie powiązać zawodnika ze składem ESPN tego spotkania.'],reason:'Nie oceniamy rynku zawodnika bez potwierdzonego ID zawodnika i drużyny.',evidence:[],dataStatus:'player_not_matched'};
 const player=unique[0],history=await readSiteHistory(fixture.sport,{route:fixture.route});
 const query={sport:fixture.sport,route:fixture.route,teamId:player.teamId,cutoff:new Date().toISOString(),count:10,currentDescriptive:true};
 const recent=await loadRecentPlayerMatches(history.events,query);
 const form=await buildPlayerForm(recent.events,query);
 const found=form.players.find(row=>String(row.id)===player.id);
 const market=(String(item.market||'')+' '+String(item.pick||'')).toLowerCase();
 const metric=/\b(ast|assists|asysty)\b/.test(market)?'AST':/\b(reb|rebounds|zbiórki)\b/.test(market)?'REB':/\b(shots|strzały|strzaly|sog)\b/.test(market)?(fixture.sport==='football'?'SH':'S'):/\b(goals|gole)\b/.test(market)?'G':/\b(points|pts|punkty)\b/.test(market)?'PTS':null;
 const line=item.line!==null&&item.line!==undefined&&item.line!==''&&Number.isFinite(Number(item.line))?Number(item.line):null;
 const direction=item.direction==='under'?'under':item.direction==='over'?'over':/\bunder\b|poniżej/.test(market)?'under':/\bover\b|powyżej/.test(market)?'over':null;
 if(!found||!player.teamId||!metric||line===null||!direction||!found.metrics?.[metric])return {score:null,risk:'nieocenione',positives:[],negatives:['Brak pełnego zestawu: potwierdzonego zawodnika, właściwej statystyki, linii lub historii boxscore.'],reason:'Nie można policzyć wyników względem dokładnej linii z kuponu. Nie podstawiamy innej statystyki ani progu.',evidence:[],dataStatus:'player_market_incomplete'};
 const stat=found.metrics[metric],obs=stat.observations||[],values=obs.map(row=>row.value),hits=values.filter(value=>direction==='over'?value>line:value<line).length;
 const avg=stat.average,median=stat.median,last5=stat.last5Average,minutes=found.minutes;
 const injuryRows=(summary.injuries||[]).flatMap(group=>(group.injuries||[]).map(row=>({id:String(row.athlete?.id||''),status:row.status||'status niepodany',detail:row.shortComment||row.longComment||''}))).filter(row=>row.id===player.id);
 const positives=['Linia '+direction+' '+line+': przekroczona w '+hits+'/'+obs.length+' ostatnich dostępnych występów ('+obs.map(row=>row.value).join(', ')+').',
  'Średnia: '+score(avg)+', mediana: '+score(median)+', średnia z ostatnich pięciu: '+score(last5)+'.'];
 const negatives=[];
 if(obs.length<8)negatives.push('Próba obejmuje tylko '+obs.length+' potwierdzonych występów; wymagana do oceny pełniejsza próba to co najmniej 8.');
 if(minutes)positives.push('Średni czas gry z '+minutes.sample+' występów: '+score(minutes.average)+' min; ostatnie pięć: '+score(minutes.last5Average)+' min.');
 else negatives.push('Źródło nie dostarczyło porównywalnych minut gry.');
 if(injuryRows.length)negatives.push('Raport ESPN dla tego zawodnika: '+injuryRows.map(row=>row.status+(row.detail?' — '+row.detail:'')).join('; ')+'.');
 else negatives.push('Brak wpisu w raporcie kontuzji nie potwierdza pełnej dyspozycyjności zawodnika.');
 if(last5<line&&direction==='over')negatives.push('Średnia ostatnich pięciu występów jest poniżej wymaganej linii.');
 if(last5>line&&direction==='under')negatives.push('Średnia ostatnich pięciu występów jest powyżej wymaganej linii.');
 const ratio=obs.length?hits/obs.length:0;
 const rating=obs.length>=8?(ratio>=.8?7:ratio>=.7?6:ratio>=.6?5:ratio>=.5?4:3):null;
 return {score:rating,risk:rating===null?'nieocenione':rating>=6?'umiarkowane':'wysokie',positives,negatives,
  reason:'Historyczny licznik dla dokładnej linii i rynku. To częstość z próby, nie prawdopodobieństwo przyszłego wyniku.',
  evidence:['Zawodnik: '+player.name+'. Źródło: ESPN.', 'Rynek: '+metric+'; kierunek: '+direction+'; linia: '+line+'.',
   'Występy: '+obs.map(row=>row.date.slice(0,10)+' — '+row.value).join('; '),
   'Próba: '+obs.length+'; trafienia historyczne: '+hits+'/'+obs.length+'.',
   'Minuty: '+(minutes?minutes.observations.map(row=>row.date.slice(0,10)+' — '+score(row.value)+' min').join('; '):'brak danych')].concat(recent.coverage?.reason?[recent.coverage.reason]:[]),
  dataStatus:'verified_player_boxscores',playerId:player.id};
}
async function analyzeItem(item){
 const resolved=await findFixture(item);
 if(resolved.status!=='matched')return {...item,score:null,risk:'nieocenione',positives:[],negatives:[resolved.reason],reason:'Brak jednoznacznego dopasowania do źródła danych. Nie dopisujemy statystyk na podstawie domysłów.',evidence:[],dataStatus:resolved.status};
 const fixture=resolved.fixture;
 const isPlayer=Boolean(item.player)||/\b(player prop|player points|player rebounds|player assists|player shots|zawodnik|zawodnika|gracz|gracza)\b/.test(normalize(item.market+' '+item.pick));
 if(isPlayer){
  if(fixture.route==='soccer/pol.1')return {...item,event:fixture.home+' – '+fixture.away,score:null,risk:'nieocenione',positives:[],negatives:['Źródło Ekstraklasy nie udostępnia statystyk zawodników.'],reason:'Nie ma wiarygodnych danych zawodnika dla tego rynku.',evidence:[],dataStatus:'player_data_unsupported'};
  try{return {...item,event:fixture.home+' – '+fixture.away,fixtureDate:fixture.startTime,league:LABELS[fixture.route]||fixture.route,
   source:'ESPN — boxscore zawodnika',sourceUrl:sourceUrl(fixture.route),...await analyzePlayerItem(item,fixture)};}
  catch(error){return {...item,event:fixture.home+' – '+fixture.away,score:null,risk:'nieocenione',positives:[],negatives:['Nie udało się pobrać i zweryfikować historii boxscore zawodnika: '+error.message],reason:'Brak wiarygodnych danych dla dokładnej linii.',evidence:[],dataStatus:'player_data_unavailable'};}
 }
 let facts=null,warning=null,currentEvidence=[];
 if(fixture.route==='soccer/pol.1'){
  currentEvidence.push('TheSportsDB nie dostarcza dla tego wydarzenia zweryfikowanego raportu absencji ani potwierdzonego składu.');
 }else{
  try{
   const detail=await fetchJSON('https://site.api.espn.com/apis/site/v2/sports/'+fixture.route+'/summary?event='+encodeURIComponent(fixture.id),{timeoutMs:6500,retries:1});
   const injuryRows=(detail.injuries||[]).flatMap(group=>(group.injuries||[]).map(row=>({team:group.team?.displayName||'Drużyna',player:row.athlete?.displayName||'Zawodnik',status:row.status||'status niepodany',detail:row.shortComment||row.longComment||''})));
   if(injuryRows.length)currentEvidence.push('Raport absencji ESPN: '+injuryRows.map(row=>row.team+' — '+row.player+': '+row.status+(row.detail?' ('+row.detail+')':'')).join('; ')+'.');
   else currentEvidence.push('Raport absencji ESPN: brak wpisów dla tego meczu. Brak wpisu nie potwierdza, że wszyscy zawodnicy są dostępni.');
   const competition=(detail.header?.competitions||[]).find(row=>String(row.id)===String(fixture.id));
   const state=competition?.status?.type?.state;
   if(state==='pre')currentEvidence.push('Skład: spotkanie jeszcze się nie rozpoczęło; źródło nie potwierdza składu wyjściowego.');
   else if(state==='in'||state==='post')currentEvidence.push('Skład: spotkanie rozpoczęte lub zakończone; dane boxscore nie są prognozą przedmeczową.');
   else currentEvidence.push('Skład: brak potwierdzonego statusu składu w źródle.');
  }catch{currentEvidence.push('Nie udało się pobrać bieżącego raportu absencji i składu z ESPN.');}
 }
 try{
  if(fixture.route==='soccer/pol.1'){const h=await loadEkstraklasaHistory();facts=buildMatchAnalysis(h.events,{sport:'football',route:fixture.route,homeId:fixture.homeId,awayId:fixture.awayId,cutoff:new Date().toISOString(),fixtureId:fixture.fixtureId});}
  else{const h=await readSiteHistory(fixture.sport,{route:fixture.route});facts=buildMatchAnalysis(h.events,{sport:fixture.sport,route:fixture.route,homeId:fixture.homeId,awayId:fixture.awayId,cutoff:new Date().toISOString(),fixtureId:fixture.fixtureId});}
 }catch{warning='Nie udało się odczytać historii tej ligi.';}
 const scored=scoreSelection(item,fixture,facts);
 return {...item,event:fixture.home+' – '+fixture.away,fixtureDate:fixture.startTime,league:LABELS[fixture.route]||fixture.route,
  source:fixture.route==='soccer/pol.1'?'TheSportsDB / dane historyczne SportLab':'ESPN / dane historyczne SportLab',sourceUrl:fixture.route==='soccer/pol.1'?'https://www.thesportsdb.com':sourceUrl(fixture.route),...scored,evidence:[...(scored.evidence||[]),...currentEvidence],...(warning?{dataWarning:warning}:{})};
}
export default async function handler(req,res){
 if(req.method!=='POST'){res.setHeader('Allow','POST');return failure(res,405,'Dozwolona jest tylko metoda POST.');}
 try{
  const {image,mimeType}=req.body||{};
  if(!ALLOWED_TYPES.has(mimeType)||typeof image!=='string')return failure(res,400,'Prześlij zdjęcie JPG, PNG lub WEBP.');
  const encoded=image.replace(/^data:[^;]+;base64,/,'');
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||Math.floor(encoded.length*3/4)>MAX_IMAGE_BYTES)return failure(res,413,'Zdjęcie jest nieprawidłowe lub przekracza limit 3 MB.');
  const parsed=await readSlip(encoded,mimeType);
  if(!parsed.readable||!Array.isArray(parsed.selections)||!parsed.selections.length)return res.status(200).json({analysis:{readable:false,summary:'Nie udało się jednoznacznie odczytać typów. Prześlij wyraźniejsze zdjęcie.',selections:[],verificationMode:'no_data'}});
  const selections=await Promise.all(parsed.selections.slice(0,20).map(analyzeItem));
  const rated=selections.filter(row=>Number.isFinite(row.score));
  const overallScore=rated.length===selections.length&&rated.length?Math.min(...rated.map(row=>row.score)):null;
  const couponPositives=rated.length?[rated.length+' z '+selections.length+' typów otrzymało ocenę na podstawie zapisanej historii.']:['Brak typów z wystarczającymi danymi do wskazania mocnych stron.'];
  const couponNegatives=selections.filter(row=>!Number.isFinite(row.score)).map(row=>(row.pick||row.event||'Typ')+': '+row.reason);
  if(selections.length>1)couponNegatives.push('Każdy dodatkowy typ w kuponie łączonym zwiększa łączne ryzyko.');
  couponNegatives.push('Ocena nie jest prawdopodobieństwem wygranej ani wyceną opłacalności kursu.');
  return res.status(200).json({analysis:{readable:true,checkedAt:new Date().toISOString(),verificationMode:'structured_sports_data',overallScore,
   summary:overallScore!==null?'Ocena kuponu odpowiada najsłabszemu ocenionemu typowi ('+overallScore+'/10), ponieważ wszystkie pozycje muszą wejść. Oceniono '+rated.length+' typów; nie jest to prawdopodobieństwo wygranej.':'Nie wystawiono oceny kuponu, ponieważ co najmniej jeden typ nie ma wystarczających zweryfikowanych danych.',
   couponPositives,couponNegatives,selections,strongestPoint:[...rated].sort((a,b)=>b.score-a.score)[0]?.pick||'Brak danych.',
   riskiestPoint:selections.find(row=>!Number.isFinite(row.score))?.pick||[...selections].sort((a,b)=>(a.score??0)-(b.score??0))[0]?.pick||'Brak danych.',
   missingInformation:[...new Set(selections.filter(row=>!Number.isFinite(row.score)).map(row=>row.reason))],
   limitations:'Odczyt kuponu jest wykonywany przez model wizji, a argumenty sportowe pochodzą z danych historycznych SportLab/ESPN. Brak potwierdzonych danych nie jest zastępowany domysłami. Nie deklarujemy aktualnych kontuzji, składów, minut ani kursów, jeśli źródło ich nie potwierdza.',
   sources:[...new Map(selections.filter(row=>row.sourceUrl).map(row=>[row.sourceUrl,{title:row.source,url:row.sourceUrl}])).values()]}});
 }catch(error){
  console.error('Slip analyzer error:',error.status||500,error.message);
  return failure(res,error.status===429?429:error.status===401||error.status===403?503:error.status||502,error.message||'Nie udało się przeanalizować kuponu.');
 }
}

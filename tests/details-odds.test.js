import test from 'node:test';
import assert from 'node:assert/strict';
import details from '../api/details.js';

const id = '401900001';
function source() {
  const start = new Date(Date.now() + 3 * 3600000).toISOString();
  return { header: { id, competitions: [{ id, date: start, status: { type: { state: 'pre', completed: false } }, competitors: [
    { id: '1', homeAway: 'home', team: { id: '1', displayName: 'Test Home' } },
    { id: '2', homeAway: 'away', team: { id: '2', displayName: 'Test Away' } },
  ] }] }, pickcenter: [{ provider: { id: '123', name: 'Example' }, homeTeamOdds: { teamId: '1', moneyLine: -200 }, awayTeamOdds: { teamId: '2', moneyLine: 170 },
    moneyline: { displayName: 'Moneyline including overtime', home: { close: { odds: '-200' } }, away: { close: { odds: '+170' } } },
    total: { displayName: 'Total (including overtime)', over: { close: { line: 'o230.5', odds: '-110' } }, under: { close: { line: 'u230.5', odds: '-110' } } },
  }] };
}
const response = () => ({ statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name] = value; }, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } });
async function call() { const res = response(); await details({ method: 'GET', query: { sport: 'nba', route: 'basketball/nba', id } }, res); return res; }

test('details reuses one source response for exact match odds and availability', async t => {
  const data = source();
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => data }));
  const res = await call();
  assert.equal(res.statusCode, 200); assert.equal(fetch.mock.callCount(), 1);
  assert.equal(res.body.odds.fixtureId, `basketball/nba:${id}`);
  assert.equal(res.body.odds.startTime, data.header.competitions[0].date);
  assert.equal(res.body.odds.fetchedAt, res.body.fetchedAt);
  assert.equal(res.body.odds.quotes.length, 2);
  assert.equal(res.body.odds.quotes[1].line, 230.5);
  assert.equal(res.body.odds.quotes[0].outcomes[0].decimal, 1.5);
  assert.equal(res.headers['Cache-Control'], 'public, s-maxage=60');
  assert.ok(!JSON.stringify(res.body.odds).includes('probability'));
});

test('details keeps anonymous or completed source results out of active price badges', async t => {
  let data = source(); delete data.header.competitions;
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => data }));
  assert.equal((await call()).body.odds, null);
  data = source(); data.header.competitions[0].status.type = { state: 'post', completed: true };
  const closed = await call();
  assert.equal(closed.body.odds.status, 'closed');
  assert.deepEqual(closed.body.odds.quotes, []);
});

test('details retains targeted player source conflicts even when other player prices are available',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-11-29T18:00:00.000Z')});
  const data=source();data.pickcenter[0].provider={id:'100',name:'DraftKings'};data.pickcenter[0].header={text:'Game Odds'};
  const core='http://sports.core.api.espn.com/v2/sports/basketball/leagues/nba';
  const prop=(player,threshold,american,decimal)=>({type:{id:'220',name:'Rebounds Milestones'},competition:{$ref:`${core}/events/${id}/competitions/${id}`},provider:{$ref:`${core}/casinos/100`},athlete:{$ref:`${core}/athletes/${player}`},current:{target:{value:threshold,displayValue:`${threshold}+`}},odds:{american:{value:american},decimal:{value:decimal},total:{value:`${threshold}+`}},lastUpdated:'2026-11-29T17:50:00.000Z'});
  const props={count:3,pageIndex:1,pageCount:1,pageSize:1000,items:[prop('33',5,431,5.31),prop('33',7,-870,1.11),prop('44',4,-110,1.91)]};
  t.mock.method(globalThis,'fetch',async url=>{
    const path=new URL(String(url)).pathname;
    const body=path.includes('/propBets')?props:path.endsWith('/roster')?{team:{id:path.includes('/teams/1/')?'1':'2'},athletes:path.includes('/teams/1/')?[{id:'33'},{id:'44'}]:[]}:data;
    return {ok:true,json:async()=>body,text:async()=>JSON.stringify(body)};
  });
  const res=await call();assert.equal(res.statusCode,200);
  assert.equal(res.body.odds.status,'available');
  assert.ok(res.body.odds.quotes.some(q=>q.playerId==='44'));
  assert.ok(!res.body.odds.quotes.some(q=>q.playerId==='33'));
  assert.ok(res.body.odds.unavailableMarkets.some(q=>q.playerId==='33'&&q.teamId==='1'&&q.metric==='REB'&&q.reasonCode==='inconsistent_ladder'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { oddsHTML } from '../public/odds-view.js';
const now = Date.parse('2026-11-29T18:00:00.000Z');
const event = { id: 'basketball/nba:401910051', sport: 'nba', route: 'basketball/nba', homeId: '29', awayId: '13', home: 'Home', away: 'Away', date: '2026-11-29T21:00:00.000Z', state: 'pre' };
function data() {
 const at = new Date(now).toISOString();
 return {fixtureId:event.id,sport:event.sport,route:event.route,homeId:event.homeId,awayId:event.awayId,startTime:event.date,status:'available',source:'ESPN',fetchedAt:at,quotes:[{provider:'DraftKings',market:'total_points',line:229.5,scope:'including_overtime',freshness:'unverified',observedAt:at,quotedAt:null,outcomes:[{side:'over',direction:'over',line:229.5,american:-110,decimal:1.909091},{side:'under',direction:'under',line:229.5,american:-110,decimal:1.909091}]}]};
}
const render = (value=data(), fixture=event, clock=now) => oddsHTML(value,fixture,{now:clock});
test('the full source panel preserves a coherent exact line but cannot relabel an outcome from another line',()=>{
 assert.match(render(),/<table>/); assert.match(render(),/229,5 pkt/);
 for(const mutate of [d=>d.quotes[0].outcomes[0].line=230.5,d=>d.quotes[0].outcomes.pop(),d=>d.quotes[0].outcomes[0].american=200,d=>d.quotes[0].outcomes[0].side='under']){
  const value=data();mutate(value);assert.doesNotMatch(render(value),/<table>|data-use-source-line/);
 }
});
test('source detail tables hide expired, stale, future and post-start prices just like pick badges',()=>{
 assert.doesNotMatch(render(data(),event,now+300001),/<table>/);
 assert.doesNotMatch(render(data(),event,Date.parse(event.date)),/<table>/);
 assert.doesNotMatch(render(data(),{...event,state:'in'}),/<table>/);
 for(const mutate of [d=>d.quotes[0].freshness='stale',d=>d.quotes[0].quotedAt=new Date(now+1000).toISOString(),d=>d.quotes[0].observationValidUntil=new Date(now-1).toISOString(),d=>d.quotes[0].observedAt=new Date(now-300001).toISOString()]){
  const value=data();mutate(value);assert.doesNotMatch(render(value),/<table>|data-use-source-line/);
 }
});

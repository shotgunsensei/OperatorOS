import {test} from 'node:test';
import assert from 'node:assert/strict';
import {boardOpenChecklist,sameBoardChecklist,printBoardChecklist} from '../src/components/industry/hoa-board-open-checklist.ts';
const officer={id:'officer-1',name:'Officer <One>'};
const base={meetingId:'meeting',meetingTitle:'Board & meeting',revision:2,itemId:'item',topic:'Gate <script>alert(1)</script>',sourceOwnerId:officer.id,sourceDueOn:'2027-01-04',sourceDigest:'a'.repeat(64),timing:'overdue',followthrough:null,sourceAction:'PRIVATE source wording'};
const queue=(current:unknown[],more=false)=>({current,officers:[officer],more,superseded:[{topic:'PRIVATE superseded'}]});
test('open action checklist includes only current open actions ordered by due date, not private evidence or signed history',()=>{
 const follow={id:'assignment',meetingId:'meeting',revision:2,itemId:'item2',sourceDigest:'b'.repeat(64),officerId:'officer-1',dueOn:'2027-01-02',acknowledgedAt:'2027-01-01T12:00:00Z',directive:'PRIVATE notes'};
 const submitted={...base,itemId:'item2',sourceDigest:'b'.repeat(64),followthrough:follow,completion:{status:'submitted',evidenceReference:'PRIVATE evidence'},timing:'acknowledged',dueTiming:'due'};
 const completed={...submitted,itemId:'item3',followthrough:{...follow,itemId:'item3',id:'assignment2'},completion:{status:'internally-reviewed'}};
 const report=boardOpenChecklist(queue([base,submitted,completed]))!;
 assert.deepEqual(report.rows.map(row=>[row.itemId,row.due,row.stage]),[['item2','2027-01-02','Awaiting independent review'],['item','2027-01-04','Needs follow-through assignment']]);
 const html=printBoardChecklist(report);
 assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
 assert.doesNotMatch(html,/<script>|PRIVATE|assignment2/);
 assert.match(html,/Internal working copy/);
});
test('exact report refuses duplicate or inconsistent identities; changed basis or partial queue cannot silently reuse report',()=>{
 const original=boardOpenChecklist(queue([base]))!;
 assert.equal(boardOpenChecklist(queue([base,base])),null);
 assert.equal(boardOpenChecklist(queue([{...base,sourceDueOn:'2027-02-30'}])),null);
 assert.equal(boardOpenChecklist(queue([{...base,followthrough:{id:'x',meetingId:'other',revision:2,itemId:'item',sourceDigest:base.sourceDigest,officerId:'officer-1',dueOn:'2027-01-04',acknowledgedAt:null}}])),null);
 assert.equal(sameBoardChecklist(original,boardOpenChecklist(queue([{...base,sourceDigest:'c'.repeat(64)}]))),false);
 const partial=boardOpenChecklist(queue([base],true))!;
 assert.equal(sameBoardChecklist(original,partial),false);
 assert.match(printBoardChecklist(partial),/Partial queue/);
});

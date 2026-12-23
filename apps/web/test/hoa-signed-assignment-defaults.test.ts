import assert from 'node:assert/strict';
import test from 'node:test';
import {signedAssignmentDefaults,fillSignedAssignmentBlanks,eligibleAssignmentOfficers} from '../src/components/industry/hoa-signed-assignment-defaults.ts';
const source={sourceOwnerId:'a',sourceDueOn:'2026-12-31',sourceAction:'Inspect the common gate.'};
const officers=[{id:'a',name:'Alex'},{id:'b',name:'Alex'}];
test('signed defaults use an exact unique eligible ID, valid date, and complete bounded source action',()=>{
 assert.deepEqual(signedAssignmentDefaults(source,officers),{officer:'a',due:'2026-12-31',directive:source.sourceAction});
 assert.equal(signedAssignmentDefaults(source,[officers[1]]).officer,'');
 assert.equal(signedAssignmentDefaults(source,[officers[0],officers[0]]).officer,'');
 assert.deepEqual(eligibleAssignmentOfficers([officers[0],officers[0],officers[1]]),[officers[1]]);
 for(const sourceDueOn of ['2026-02-30','2026-2-03','1999-05-01','2100-01-01'])assert.equal(signedAssignmentDefaults({...source,sourceDueOn},officers).due,'');
 assert.equal(signedAssignmentDefaults({...source,sourceAction:'x'.repeat(601)},officers).directive,'');
});
test('one tap fills only blanks and never overwrites a manager draft',()=>{
 const values={officer:'b',due:'',directive:'Keep my own next step.'};
 assert.deepEqual(fillSignedAssignmentBlanks(values,signedAssignmentDefaults(source,officers)),{...values,due:'2026-12-31'});
 assert.deepEqual(fillSignedAssignmentBlanks({officer:'',due:'2027-01-03',directive:''},signedAssignmentDefaults(source,officers)),{officer:'a',due:'2027-01-03',directive:source.sourceAction});
});

import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {practiceConsentKey} from '../src/components/industry/pet-homework-exact-consent.ts';
const visit={id:'visit',version:1},handoff={id:'handoff',version:2},edition={id:'edition',version:3};
test('review consent is tied to exact tenant actor role and three record editions',()=>{
 const key=practiceConsentKey('tenant','actor',true,visit,handoff,edition);
 assert.equal(practiceConsentKey('tenant','actor',true,{...visit},{...handoff},{...edition}),key);
 for(const candidate of [
  practiceConsentKey('other','actor',true,visit,handoff,edition),
  practiceConsentKey('tenant','other',true,visit,handoff,edition),
  practiceConsentKey('tenant','actor',false,visit,handoff,edition),
  practiceConsentKey('tenant','actor',true,{...visit,version:2},handoff,edition),
  practiceConsentKey('tenant','actor',true,visit,{...handoff,version:3},edition),
  practiceConsentKey('tenant','actor',true,visit,handoff,{id:'new',version:1}),
  practiceConsentKey('tenant','actor',true,visit,handoff,{...edition,version:4}),
 ])assert.notEqual(candidate,key);
});

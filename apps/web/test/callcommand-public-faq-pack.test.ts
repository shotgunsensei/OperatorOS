import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePublicFaqPack} from '../src/components/module-shells/callcommand-public-faq-pack.ts';

test('public FAQ pack loads actual tab-separated business questions and their exact reviewed answers',()=>{
 assert.deepEqual(parsePublicFaqPack('Question\tAnswer\r\nWhere is parking?\tUse the east visitor lot.\r\nWhat are your hours?\t9am to 5pm, weekdays.\r\n',[],8),
  {rows:[{question:'Where is parking?',answer:'Use the east visitor lot.'},{question:'What are your hours?',answer:'9am to 5pm, weekdays.'}],error:null});
});
test('public FAQ pack rejects blanks, extra columns, duplicates and insufficient capacity without loading any partial draft',()=>{
 for(const [paste,existing,available] of [
  ['Where is parking?\tUse the lot\n',[],8],
  ['Where is parking?\tUse the lot\nHours?\t\n',[],8],
  ['Where is parking?\tUse the lot\tExtra\nHours?\tWeekdays',[],8],
  ['Where is parking?\tUse the lot\nWHERE IS PARKING?\tUse the east lot',[],8],
  ['Where is parking?\tUse the lot\nHours?\tWeekdays',['where is parking?'],8],
  ['Where is parking?\tUse the lot\nHours?\tWeekdays',[],1],
  ['Where is parking?\tUse the lot\n\nHours?\tWeekdays',[],8],
 ] as [string,string[],number][]){
  const result=parsePublicFaqPack(paste,existing,available);assert.equal(result.rows,null);assert.equal(typeof result.error,'string');
 }
});

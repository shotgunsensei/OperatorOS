import {test} from 'node:test';
import assert from 'node:assert/strict';
const item={id:'burger',name:'Burger',variants:[{id:'small',name:'Single',priceCents:700},{id:'large',name:'Double',priceCents:1000}],modifierGroups:[{id:'toppings',name:'Toppings',minimum:0,maximum:2,options:[{id:'cheese',name:'Cheese',cents:100},{id:'onion',name:'Onion',cents:0}]}]};
const line={itemId:'burger',variantId:'large',quantity:2,modifierIds:['cheese']};
test('draft records the exact variant and named modifier selections to distinguish two orders',async()=>{
 const helper=await import('../src/components/industry/food-draft-line.ts');
 const entry=helper.foodDraftEntry(item,line);
 assert.ok(entry);
 assert.equal(entry.label,'Burger');
 assert.equal(entry.choiceLabel,'Double · Toppings: Cheese');
 assert.deepEqual(entry.line,line);
 const other=helper.foodDraftEntry(item,{...line,modifierIds:['onion']});
 assert.equal(other?.choiceLabel,'Double · Toppings: Onion');
 assert.equal(helper.foodDraftEntry(item,{...line,variantId:'removed'}),null);
 assert.equal(helper.foodDraftEntry(item,{...line,modifierIds:['unknown']}),null);
 assert.equal(helper.foodDraftEntry(item,{...line,modifierIds:['cheese','cheese']}),null);
 const malformed={...item,modifierGroups:[...item.modifierGroups,{id:'duplicate',name:'Duplicate',minimum:0,maximum:1,options:[{id:'cheese',name:'Cheese again',cents:0}]}]};
 assert.equal(helper.foodDraftEntry(malformed,{...line,modifierIds:['cheese','unknown']}),null);
});
test('quantity quick picks update only the exact draft line and preserve choices',async()=>{
 const helper=await import('../src/components/industry/food-draft-line.ts');
 const first=helper.foodDraftEntry(item,line)!;
 const second=helper.foodDraftEntry(item,{...line,modifierIds:['onion']})!;
 const entries=[first,second];
 const updated=helper.changeFoodDraftQuantity(entries,first,5);
 assert.deepEqual(updated[0].line,{...line,quantity:5});
 assert.strictEqual(updated[1],second);
 assert.equal(updated[0].choiceLabel,first.choiceLabel);
 assert.strictEqual(helper.changeFoodDraftQuantity(updated,first,3),updated);
 for(const invalid of [0,101,2.5,Number.NaN]) assert.strictEqual(helper.changeFoodDraftQuantity(entries,first,invalid),entries);
});

test('exact unsent draft line can be replaced or split without changing other choices',async()=>{
 const helper=await import('../src/components/industry/food-draft-line.ts');
 const original=helper.foodDraftEntry(item,line)!;
 const other=helper.foodDraftEntry(item,{...line,modifierIds:['onion']})!;
 const entries=[original,other];
 const revised=helper.reviseFoodDraftEntry(entries,original,item,{...line,variantId:'small',modifierIds:['onion']},false);
 assert.deepEqual(revised[0].line,{...line,variantId:'small',modifierIds:['onion']});
 assert.strictEqual(revised[1],other);
 const split=helper.reviseFoodDraftEntry(entries,original,item,{...line,quantity:1,modifierIds:['onion']},true);
 assert.deepEqual(split.map(r=>r.line),[{...line,quantity:1},{...line,quantity:1,modifierIds:['onion']},other.line]);
 assert.strictEqual(split[2],other);
 assert.strictEqual(helper.reviseFoodDraftEntry(split,original,item,{...line,quantity:1},true),split);
 assert.strictEqual(helper.reviseFoodDraftEntry(entries,original,item,{...line,quantity:2},true),entries);
 assert.strictEqual(helper.reviseFoodDraftEntry(entries,original,item,{...line,variantId:'unknown'},false),entries);
});

test('simple duplicate draft rows compact exactly without grouping reviewed choices or overflowing a line',async()=>{
 const {compactSimpleFoodDraft}=await import('../src/components/industry/food-draft-line.ts');
 const simple={label:'Tea',choiceLabel:'',line:{itemId:'tea',variantId:'regular',modifierIds:[],quantity:1}};
 const review={label:'Burger',choiceLabel:'Double · Toppings: Cheese',line};
 const many={...simple,line:{...simple.line,quantity:99}};
 const entries=[simple,review,many,simple];
 const grouped=compactSimpleFoodDraft(entries,new Set(['tea','burger']));
 assert.deepEqual(grouped,[{...simple,line:{...simple.line,quantity:100}},review,simple]);
 assert.strictEqual(grouped[1],review);
 assert.strictEqual(compactSimpleFoodDraft(entries,new Set()),entries);
});

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

for(const module of ['OutCall','FaultlineLab']) test(module+' layout styles render before ready-only shell content',()=>{
  const name=module+'Shell.tsx';
  const file=ts.createSourceFile(name,
    readFileSync(new URL('../src/components/module-shells/'+name,import.meta.url),'utf8'),
    ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let shell:ts.JsxElement|undefined;
  const walk=(node:ts.Node)=>{
    if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(file)==='ModuleApplicationShell')shell=node;
    ts.forEachChild(node,walk);
  };
  walk(file);
  assert.ok(shell,'Expected the canonical module shell');
  const parent=shell.parent;
  assert.ok(ts.isJsxFragment(parent),'Loading and ready states must have the same shell-scoped styles');
  const index=parent.children.indexOf(shell);
  assert.ok(parent.children.some((node,position)=>position<index&&ts.isJsxElement(node)&&
    node.openingElement.tagName.getText(file)==='style'&&node.children.some(child=>ts.isJsxExpression(child)&&
      child.expression?.getText(file)==='routeCss')),
  'Layout styles must be mounted before the shell has resolved authorization and workspace data');
  assert.ok(!shell.children.some(node=>ts.isJsxElement(node)&&node.openingElement.tagName.getText(file)==='style'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { connectProject } from './project-bridge.ts';

test('Forge identifies the current project and uses the project resolver', async () => {
  const calls: unknown[] = [];
  const connection = await connectProject(async () => ({
    getContext: async () => ({ extension: {project:{key:'ABC',id:'100'}} }),
    invoke: async (name,payload) => { calls.push([name,payload]); return {ok:true}; }
  }));
  assert.equal(connection.key,'ABC');
  await connection.call({op:'list'});
  assert.deepEqual(calls,[['project',{op:'list'}]]);
});

test('outside Jira and without project context, no project can be invoked', async () => {
  const offline = await connectProject(async () => { throw Error('outside'); });
  assert.equal(offline.key,'');
  const none = await connectProject(async () => ({
    getContext: async () => ({extension:{}}), invoke: async () => assert.fail('no call')
  }));
  assert.equal(none.key,'');
  assert.equal((await none.call({op:'list'}) as {ok:boolean}).ok,false);
});

// Run: node scripts/test-design-os-projects.ts
// The File Library picker's "Design Projects" list must come only from the
// caller's own org's Design OS. Regression for 2026-12-23: every org's picker
// listed Barnhaus's design projects.
import assert from 'node:assert/strict';
import { getDesignProjectsForOrg } from '../lib/design-os-projects.ts';

type Call = { url: string; key: string };

function fakeAdmin(orgRow: unknown, fail = false) {
  return {
    from(table: string) {
      assert.equal(table, 'organizations');
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          if (fail) throw new Error('database unavailable');
          return { data: orgRow, error: null };
        },
      };
    },
  };
}

function designOsFactory(rows: unknown[] | 'unreachable') {
  const calls: Call[] = [];
  const factory = (url: string, key: string) => {
    calls.push({ url, key });
    return {
      from(table: string) {
        assert.equal(table, 'projects');
        return {
          select() { return this; },
          order() {
            return {
              // A plain thenable: awaiting it resolves with the rows, or rejects
              // when "unreachable" is requested.
              then(onFulfilled: (v: unknown) => unknown) {
                if (rows === 'unreachable') throw new Error('Design OS unreachable');
                return onFulfilled({ data: rows, error: null });
              },
            };
          },
        };
      },
    };
  };
  return { calls, factory };
}

const barnhaus = { design_os_url: 'https://design-os.example', design_os_key: 'key-a' };
const rows = [
  { client_name: '  Alvarez  ' },
  { client_name: 'Alvarez' },
  { client_name: 'Boatwright' },
  { client_name: '' },
  { client_name: null },
];

// 1. An org without a Design OS gets nothing and Design OS is never asked.
{
  const d = designOsFactory(rows);
  assert.deepEqual(await getDesignProjectsForOrg(fakeAdmin(null) as never, 'org-none', d.factory as never), []);
  assert.deepEqual(
    await getDesignProjectsForOrg(fakeAdmin({ design_os_url: null, design_os_key: null }) as never, 'org-none', d.factory as never),
    [],
  );
  assert.equal(d.calls.length, 0, 'Design OS must not be called for an org without one');
}

// 2. A half-configured org (address without key, or key without address) gets nothing.
{
  const d = designOsFactory(rows);
  await getDesignProjectsForOrg(fakeAdmin({ design_os_url: 'https://design-os.example', design_os_key: null }) as never, 'org-half', d.factory as never);
  await getDesignProjectsForOrg(fakeAdmin({ design_os_url: null, design_os_key: 'key-a' }) as never, 'org-half', d.factory as never);
  assert.equal(d.calls.length, 0);
}

// 3. An org with its own Design OS gets its own client names, once each, trimmed.
{
  const d = designOsFactory(rows);
  const out = await getDesignProjectsForOrg(fakeAdmin(barnhaus) as never, 'org-a', d.factory as never);
  assert.deepEqual(out, ['Alvarez', 'Boatwright']);
  assert.deepEqual(d.calls, [{ url: 'https://design-os.example', key: 'key-a' }]);
}

// 4. Design OS unreachable: nothing, and no error reaches the picker.
{
  const d = designOsFactory('unreachable');
  assert.deepEqual(await getDesignProjectsForOrg(fakeAdmin(barnhaus) as never, 'org-a', d.factory as never), []);
}

// 5. Org lookup fails: nothing, and Design OS is never asked.
{
  const d = designOsFactory(rows);
  assert.deepEqual(await getDesignProjectsForOrg(fakeAdmin(barnhaus, true) as never, 'org-a', d.factory as never), []);
  assert.equal(d.calls.length, 0);
}

console.log('test-design-os-projects: 5 checks passed');

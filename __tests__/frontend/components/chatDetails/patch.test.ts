import { byFile, type Change } from '@/frontend/chat/details/files/changes';
import { readPatch } from '@/frontend/chat/details/files/patch';

const patch = `diff --git a/app/page.tsx b/app/page.tsx
index 1111111..2222222 100644
--- a/app/page.tsx
+++ b/app/page.tsx
@@ -1,3 +1,3 @@ function Page() {
 one
-two
+three
 four
@@ -10,1 +10,2 @@
 ten
+--- not a header
\\ No newline at end of file
diff --git a/new file.txt b/new file.txt
new file mode 100644
--- /dev/null
+++ b/new file.txt
@@ -0,0 +1,1 @@
+hello
diff --git a/old.ts b/old.ts
deleted file mode 100644
--- a/old.ts
+++ /dev/null
@@ -1,1 +0,0 @@
-gone
diff --git a/before.ts b/after.ts
similarity index 100%
rename from before.ts
rename to after.ts
diff --git a/start.webp b/start.webp
new file mode 100644
Binary files /dev/null and b/start.webp differ
`;

it('reads which files a patch changes, and how', () => {
  expect(readPatch(patch).map(({ path, kind, added, removed }) => [path, kind, added, removed])).toEqual([
    ['app/page.tsx', 'changed', 2, 1],
    ['new file.txt', 'new', 1, 0],
    ['old.ts', 'deleted', 0, 1],
    ['after.ts', 'renamed', 0, 0],
    ['start.webp', 'new', 0, 0],
  ]);
  expect(readPatch('')).toEqual([]);
});

it('puts the steps that changed one file together', () => {
  const change = (path: string, kind: Change['kind'], added: number, at: number) =>
    ({ path, kind, added, removed: 1, step: { id: `${at}`, at } }) as Change;
  const [page, other] = byFile([
    change('page.tsx', 'changed', 3, 3), change('other.ts', 'changed', 1, 2), change('page.tsx', 'new', 10, 1),
  ]);
  expect(page).toMatchObject({ path: 'page.tsx', kind: 'new', added: 13, removed: 2 });
  expect(page.changes.map(({ step }) => step.at)).toEqual([3, 1]);
  expect(other).toMatchObject({ path: 'other.ts', kind: 'changed', added: 1 });
});

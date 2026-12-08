import { describe, expect, it } from 'vitest'
import { parsePatch } from '../src/renderer/src/diff-view'

describe('file diff presentation', () => {
  it('separates files, counts changes and resets line numbers at each hunk', () => {
    const files = parsePatch(['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -2,2 +2,2 @@', ' keep', '-old', '+new', '@@ -20 +21 @@', '-last', '+next', 'diff --git a/b.ts b/b.ts', 'new file mode 100644', '--- /dev/null', '+++ b/b.ts', '@@ -0,0 +1 @@', '+<script>literal</script>', ''].join('\n'))
    expect(files.map(({ path, additions, deletions }) => ({ path, additions, deletions }))).toEqual([{ path: 'a.ts', additions: 2, deletions: 2 }, { path: 'b.ts', additions: 1, deletions: 0 }])
    expect(files[0].lines.find(line => line.text === 'next')).toMatchObject({ newLine: 21, kind: 'added' })
    expect(files[0].lines.find(line => line.text === 'next')?.oldLine).toBeUndefined()
    expect(files[1].lines.at(-1)).toMatchObject({ text: '<script>literal</script>', newLine: 1 })
  })

  it('retains binary, rename and missing-newline evidence without turning it into source lines', () => {
    const files = parsePatch('diff --git a/icon.png b/icon.png\nBinary files a/icon.png and b/icon.png differ\ndiff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\ndiff --git a/gone.ts b/gone.ts\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n\\ No newline at end of file\n')
    expect(files[0]).toMatchObject({ path: 'icon.png', additions: 0, deletions: 0 })
    expect(files[0].lines[0].text).toContain('Binary files')
    expect(files[1].lines.at(-1)?.text).toBe('rename to new.ts')
    expect(files[2]).toMatchObject({ path: 'gone.ts', deletions: 1 })
    expect(files[2].lines.at(-1)).toMatchObject({ kind: 'meta', text: '\\ No newline at end of file' })
  })

  it('keeps quoted paths and empty patches readable', () => {
    const files = parsePatch('diff --git "a/a b.ts" "b/a b.ts"\n--- "a/a b.ts"\n+++ "b/a b.ts"\n@@ -1 +1 @@\n-a\n+b')
    expect(files[0].path).toBe('a b.ts')
    expect(parsePatch('')).toEqual([])
  })

  it('decodes Git octal UTF-8 paths and quoted metadata-only file names', () => {
    const unicode = parsePatch(String.raw`diff --git "a/\346\226\207\344\273\266.txt" "b/\346\226\207\344\273\266.txt"
--- "a/\346\226\207\344\273\266.txt"
+++ "b/\346\226\207\344\273\266.txt"
@@ -1 +1 @@
-before
+after`)
    expect(unicode[0].path).toBe('文件.txt')
    const binary = parsePatch(String.raw`diff --git "a/tab\tfile.bin" "b/tab\tfile.bin"
Binary files differ`)
    expect(binary[0].path).toBe('tab\tfile.bin')
  })
})

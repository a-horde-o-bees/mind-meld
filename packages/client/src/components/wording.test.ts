import { readdirSync, readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// The app's own modules, tests aside: where the words a person reads are written.
const DIRECTORIES = ['./', '../lib/', '../collab/']
const sources = DIRECTORIES.flatMap((directory) =>
  readdirSync(new URL(directory, import.meta.url))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => ({ name: `${directory}${name}`, text: readFileSync(new URL(`${directory}${name}`, import.meta.url), 'utf8') })),
)

/** Every piece of text a module could show: its string literals, the fixed parts of its template literals and its JSX text. Comments and names are not read. */
function textsOf(name: string, text: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) found.push(node.text)
    else if (ts.isTemplateExpression(node)) found.push(node.head.text, ...node.templateSpans.map((span) => span.literal.text))
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS))
  return found
}

describe('the words the app shows', () => {
  it('calls what users keep in a collection custom blocks and custom templates, never saved ones', () => {
    const texts = sources.flatMap(({ name, text }) => textsOf(name, text).map((said) => ({ name, said })))
    // Proof the modules were read and their texts found, so an absence is not a pass.
    expect(sources.map((source) => source.name)).toContain('./CustomBlocks.tsx')
    expect(texts.map((each) => each.said)).toContain('Delete this custom block')
    // "saved to Household by Ben" says who saved it and where, and is not the thing's name.
    expect(texts.filter((each) => /\bsaved[ -](blocks?|templates?)\b/i.test(each.said))).toEqual([])
  })
})

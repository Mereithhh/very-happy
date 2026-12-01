import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('../', import.meta.url));
const radixPackage = '@radix-ui/react-dropdown-menu';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.[jt]sx?$/.test(path) && !/\.test\.[jt]sx?$/.test(path) ? [path] : [];
  });
}

function usesRawTrigger(source: string, path: string): boolean {
  if (!source.includes(radixPackage)) return false;
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const namespaces = new Set<string>();
  const triggerNames = new Set(['Trigger', 'DropdownMenuTrigger']);

  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== radixPackage) continue;
    const imports = node.importClause?.namedBindings;
    if (imports && ts.isNamespaceImport(imports)) namespaces.add(imports.name.text);
    if (imports && ts.isNamedImports(imports) && imports.elements.some((item) => triggerNames.has((item.propertyName ?? item.name).text))) return true;
  }

  function isRawTrigger(node: ts.Node): boolean {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
      && namespaces.has(node.expression.text) && triggerNames.has(node.name.text)) return true;
    return ts.forEachChild(node, (child) => isRawTrigger(child) || undefined) ?? false;
  }

  return isRawTrigger(ast);
}

it('B-1010: only ui/Menu.tsx uses a raw Radix dropdown trigger', () => {
  const owner = join(src, 'ui/Menu.tsx');
  const offenders = sourceFiles(src)
    .filter((path) => path !== owner)
    .filter((path) => usesRawTrigger(readFileSync(path, 'utf8'), path))
    .map((path) => relative(src, path));
  expect(offenders).toEqual([]);
});

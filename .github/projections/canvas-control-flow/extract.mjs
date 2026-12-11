// Follow named values passed directly to the rail and viewport in JSX.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const { repository } = JSON.parse(readFileSync(0, 'utf8'));
function parse(path) {
  return ts.createSourceFile(path, readFileSync(join(repository.root, path), 'utf8'), ts.ScriptTarget.Latest, true);
}
const entities = new Map();
const relationships = new Map();
function entity(kind, label) {
  const id = `${kind}:${label}`;
  entities.set(id, { id, kind, label });
  return id;
}
function connect(from, to, label, node) {
  const file = node.getSourceFile();
  const id = `${from}/${label}/${to}`;
  relationships.set(id, {
    id,
    kind: 'passes',
    from,
    to,
    label,
    evidence: [
      {
        kind: 'file',
        source: file.fileName,
        location: { line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 },
      },
    ],
  });
}
function visit(node, owner) {
  if (ts.isFunctionDeclaration(node) && node.name) owner = node.name.text;
  if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
    const child = node.tagName.getText();
    if (owner && (child === 'ToolRail' || child === 'CanvasViewport')) {
      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop) || !prop.initializer || !ts.isJsxExpression(prop.initializer)) continue;
        const value = prop.initializer.expression;
        if (!value || !ts.isIdentifier(value)) continue;
        const binding = entity('binding', value.text);
        connect(entity('component', owner), binding, 'supplies', prop);
        connect(binding, entity('component', child), prop.name.getText(), prop);
      }
    }
  }
  ts.forEachChild(node, (child) => visit(child, owner));
}
visit(parse('src/client/App.tsx'));

// A control can also share a store signal without receiving a prop. Trace direct .value accesses.
const signals = new Set();
for (const statement of parse('src/client/state/canvas-store.ts').statements) {
  if (!ts.isVariableStatement(statement) || !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    continue;
  for (const decl of statement.declarationList.declarations) {
    if (decl.initializer && ts.isCallExpression(decl.initializer) && decl.initializer.expression.getText() === 'signal')
      signals.add(decl.name.getText());
  }
}
for (const component of ['ToolRail', 'CanvasViewport']) {
  const file = parse(`src/client/canvas/${component}.tsx`);
  const imports = new Map();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.moduleSpecifier.text.replace(/\.js$/, '') !== '../state/canvas-store'
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const alias of bindings.elements) {
      const name = (alias.propertyName ?? alias.name).text;
      if (signals.has(name)) imports.set(alias.name.text, name);
    }
  }
  function access(node) {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'value' &&
      ts.isIdentifier(node.expression) &&
      imports.has(node.expression.text)
    ) {
      const signal = entity('signal', imports.get(node.expression.text));
      const control = entity('component', component);
      const assignment =
        ts.isBinaryExpression(node.parent) &&
        node.parent.left === node &&
        node.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
      if (assignment) connect(control, signal, 'writes', node);
      if (!assignment || node.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        connect(signal, control, 'read by', node);
    }
    ts.forEachChild(node, access);
  }
  access(file);
}
console.log(
  JSON.stringify({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [...entities.values()],
    relationships: [...relationships.values()],
  }),
);

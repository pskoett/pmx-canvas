// Follow named values passed directly to the rail and viewport in JSX.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const { repository } = JSON.parse(readFileSync(0, 'utf8'));
const path = 'src/client/App.tsx';
const file = ts.createSourceFile(
  path,
  readFileSync(join(repository.root, path), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const entities = new Map();
const relationships = new Map();
function entity(kind, label) {
  const id = `${kind}:${label}`;
  entities.set(id, { id, kind, label });
  return id;
}
function connect(from, to, label, node) {
  const id = `${from}/${label}/${to}`;
  relationships.set(id, {
    id,
    kind: 'passes',
    from,
    to,
    label,
    evidence: [
      { kind: 'file', source: path, location: { line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 } },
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
  ts.forEachChild(node, child => visit(child, owner));
}
visit(file);
console.log(
  JSON.stringify({
    protocolVersion: 0,
    schema: 'graph/v0',
    entities: [...entities.values()],
    relationships: [...relationships.values()],
  }),
);

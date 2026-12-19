import ts from 'typescript';

// These rules collect review candidates, not defects. Exclude declarations without bodies.
export function scan(path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) throw new Error(`Cannot parse ${path}`);
  const candidates = [];
  function add(rule, offset, name) {
    candidates.push({ path, line: file.getLineAndCharacterOfPosition(offset).line + 1, rule, name });
  }
  const markers = /\b(?:TODO|FIXME|HACK|STUB|placeholder|simplified|not implemented)\b|简化|占位|暂时|待实现|未接入/gi;
  const seen = new Set();
  function comments(ranges) {
    for (const { pos, end } of ranges ?? []) {
      if (seen.has(pos)) continue;
      seen.add(pos);
      const hit = markers.exec(source.slice(pos, end));
      markers.lastIndex = 0;
      if (hit) add('comment', pos + hit.index, hit[0]);
    }
  }
  function visit(n) {
    comments(ts.getLeadingCommentRanges(source, n.pos));
    comments(ts.getTrailingCommentRanges(source, n.end));
    if (ts.isFunctionLike(n) && n.body && !ts.isConstructorDeclaration(n)) {
      const name = n.name?.getText(file) ?? n.parent.name?.getText(file) ?? '<anonymous>';
      const block = ts.isBlock(n.body) ? n.body.statements : null;
      if (block?.length === 0) add('empty', n.getStart(file), name);
      const value = !block ? n.body : block.length === 1 && ts.isReturnStatement(block[0]) ? block[0].expression : null;
      if (value && (ts.isNumericLiteral(value) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword,
        ts.SyntaxKind.NullKeyword].includes(value.kind))) add('constant', n.getStart(file), name);
    }
    ts.forEachChild(n, visit);
  }
  visit(file);
  return candidates;
}

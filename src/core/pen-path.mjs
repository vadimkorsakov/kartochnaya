export function penPathData(nodes, closed, scaleX, scaleY = scaleX) {
  const values = (x, y) => [x * scaleX, y * scaleY].map(value => Number(value.toFixed(5))).join(' ');
  const point = node => values(node.x, node.y);
  const cubic = (from, to) => ' C ' + values(from.outX ?? from.x, from.outY ?? from.y) + ' ' +
    values(to.inX ?? to.x, to.inY ?? to.y) + ' ' + point(to);
  let data = 'M ' + point(nodes[0]);
  for (let i = 1; i < nodes.length; i++) data += cubic(nodes[i - 1], nodes[i]);
  if (closed && nodes.length > 2) data += cubic(nodes.at(-1), nodes[0]) + ' Z';
  return data;
}

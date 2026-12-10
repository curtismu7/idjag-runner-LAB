import { describe, expect, it } from 'vitest';
import { loadDiagram } from './diagrams/index.js';

describe('Runner supplied Console graph', () => {
  it('keeps token returns inside PingFederate and does not invent an introspection resource call', () => {
    const graph = loadDiagram('idjagrunner-flow');
    expect(graph.edges.map(({ source, target, label }) => ({ source, target, label }))).toEqual([
      { source: 'app', target: 'as1', label: '1. pi.flow → code + PKCE → refresh' },
      { source: 'app', target: 'as1', label: '2. RFC 8693 token exchange' },
      { source: 'app', target: 'as2', label: '3. jwt-bearer: the ID-JAG' },
      { source: 'as2', target: 'app', label: '4. access token from the resource AS' },
      { source: 'as2', target: 'app', label: '5. introspection metadata from the resource AS' },
    ]);
    expect(graph.edges.every((edge) => !Object.hasOwn(edge, 'id'))).toBe(true);
    expect(graph.edges.some(({ source, target }) => source === 'mcp' || target === 'mcp')).toBe(false);
    expect(graph.steps.map((step) => step.edges)).toEqual([[0], [1], [2], [3, 4]]);
  });
});

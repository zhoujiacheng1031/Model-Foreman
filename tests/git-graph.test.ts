import { describe, expect, it } from 'vitest'
import { buildGitGraph } from '../src/renderer/src/git-graph'
const commit = (hash: string, ...parents: string[]) => ({ hash, parents })
describe('Git graph topology', () => {
  it('uses one lane for linear commits and ends at the actual root', () => {
    const graph = buildGitGraph([commit('c', 'b'), commit('b', 'a'), commit('a')])
    expect(graph.lanes).toBe(1)
    expect(graph.rows.map((row) => row.incoming)).toEqual([false, true, true])
    expect(graph.rows.at(-1)?.edges).toEqual([])
    expect(graph.boundaries).toEqual([])
  })
  it('keeps every parent edge continuous through branching and merging', () => {
    const commits = [
        commit('merge', 'main', 'feature'),
        commit('main', 'base'),
        commit('feature', 'base'),
        commit('base')
      ],
      graph = buildGitGraph(commits)
    expect(graph.lanes).toBe(2)
    expect(graph.rows[0].edges.filter((edge) => edge.start === 'node').map((edge) => edge.target)).toEqual([
      'main',
      'feature'
    ])
    for (let index = 0; index < graph.rows.length - 1; index++)
      for (const edge of graph.rows[index].edges) {
        const next = graph.rows[index + 1]
        if (edge.target === next.hash) expect(edge.to).toBe(next.lane)
        else
          expect(next.edges).toContainEqual(
            expect.objectContaining({ from: edge.to, target: edge.target, start: 'top' })
          )
      }
    expect(graph.rows[2].edges.find((edge) => edge.start === 'node')).toMatchObject({ target: 'base', to: 0 })
    expect(graph.boundaries).toEqual([])
  })
  it('distinguishes unloaded parents and disconnected histories', () => {
    const graph = buildGitGraph([commit('new', 'missing'), commit('orphan')])
    expect(graph.rows[0].edges[0]).toMatchObject({ target: 'missing', boundary: true })
    expect(graph.rows[1].incoming).toBe(false)
    expect(graph.rows[1].lane).toBe(1)
    expect(graph.boundaries).toEqual(['missing'])
  })
  it('supports octopus merges without creating duplicate parent lanes', () => {
    const graph = buildGitGraph([
      commit('m', 'a', 'b', 'c'),
      commit('a', 'root'),
      commit('b', 'root'),
      commit('c', 'root'),
      commit('root')
    ])
    expect(graph.lanes).toBe(3)
    expect(graph.rows[0].edges).toHaveLength(3)
    expect(graph.rows.at(-1)?.edges).toEqual([])
    expect(graph.boundaries).toEqual([])
  })
})

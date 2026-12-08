import type { GitCommit } from '../../shared/repository-history'

export interface GraphEdge {
  from: number
  to: number
  start: 'top' | 'node'
  color: number
  target: string
  boundary: boolean
}
export interface GraphRow {
  hash: string
  lane: number
  color: number
  incoming: boolean
  edges: GraphEdge[]
}

/** Input stays in Git's topological order. Each active lane names an actual parent. */
export function buildGitGraph(commits: Pick<GitCommit, 'hash' | 'parents'>[]) {
  let tracks: { target: string; color: number }[] = [],
    nextColor = 0,
    lanes = 1
  const loaded = new Set(commits.map((commit) => commit.hash))
  const rows: GraphRow[] = []
  for (const commit of commits) {
    const before = tracks,
      existing = before.findIndex((track) => track.target === commit.hash)
    const lane = existing < 0 ? before.length : existing
    const color = existing < 0 ? nextColor++ : before[existing].color
    const after = before.filter((track) => track.target !== commit.hash)
    commit.parents.forEach((target, index) => {
      if (!after.some((track) => track.target === target))
        after.splice(Math.min(lane + index, after.length), 0, { target, color: index === 0 ? color : nextColor++ })
    })
    const edges: GraphEdge[] = before.flatMap((track, index) =>
      track.target === commit.hash
        ? []
        : [
            {
              from: index,
              to: after.findIndex((item) => item.target === track.target),
              start: 'top' as const,
              color: track.color,
              target: track.target,
              boundary: !loaded.has(track.target)
            }
          ]
    )
    for (const target of commit.parents) {
      const to = after.findIndex((track) => track.target === target)
      edges.push({ from: lane, to, start: 'node', color: after[to].color, target, boundary: !loaded.has(target) })
    }
    rows.push({ hash: commit.hash, lane, color, incoming: existing >= 0, edges })
    lanes = Math.max(lanes, before.length, after.length, lane + 1)
    tracks = after
  }
  return { rows, lanes, boundaries: tracks.map((track) => track.target) }
}

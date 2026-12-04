import type { MemoryEntry } from '../../shared/contracts'

export const memoryStatusLabel=(status:MemoryEntry['status'])=>({candidate:'待审核',approved:'已批准',rejected:'已拒绝',superseded:'已替代',needs_revalidation:'待复验',expired:'已过期'})[status]
export const memoryKindLabel=(kind:MemoryEntry['kind'])=>({fact:'事实',decision:'决策',lesson:'经验',procedure:'流程',constraint:'约束'})[kind]

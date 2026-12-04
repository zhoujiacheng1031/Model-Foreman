import type { Effort, ExecutorKind, ModelDefinition } from '../../shared/contracts'
import { effortLabel, executorLabel, usesNativeEffort } from '../../shared/executors'
import { modelEfforts } from './model-options'
import { ReadableSelect } from './readable-select'

/** The catalog owns supported levels; native connectors own their reasoning configuration. */
export function ModelEffortSelect({label,executor,definition,value,disabled=false,onChange}:{
  label:string;executor:ExecutorKind;definition?:ModelDefinition;value:Effort;disabled?:boolean;onChange:(effort:Effort)=>void
}) {
  const efforts=modelEfforts(executor,definition)
  const native=usesNativeEffort(executor)
  const title=native?`${executorLabel(executor)} 使用客户端原生推理设置。`:!efforts.length?'此模型的推理档位不在当前目录中，请在连接器中重新检测。':`推理强度（effort level）· ${effortLabel(value)}${efforts.length===1?' · 此模型仅提供一个档位':''}`
  return <ReadableSelect aria-label={label} value={value} disabled={disabled||!efforts.length||(efforts.length===1&&efforts.includes(value))} title={title} onChange={event=>{
    const effort=event.target.value as Effort
    if(efforts.includes(effort)&&effort!==value)onChange(effort)
  }}>
    {!efforts.includes(value)&&<option value={value} disabled>{effortLabel(value)}（当前配置）</option>}
    {efforts.map(effort=><option key={effort} value={effort}>{effortLabel(effort)}</option>)}
  </ReadableSelect>
}

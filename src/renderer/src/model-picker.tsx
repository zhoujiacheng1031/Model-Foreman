import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronRight, Search, X } from 'lucide-react'
import type { ExecutorKind, RoleConfig } from '../../shared/contracts'
import { effortLabel, executorLabel, modelLabel } from '../../shared/executors'
import { ExecutorLogo } from './executor-picker'
import { configForModel, groupModelChoices, modelChoiceIsCurrent, modelChoiceLabel, modelChoiceMatches, modelChoicePath, modelFamily, modelVariantLabel, type ModelChoice } from './model-options'
import { ModelEffortSelect } from './model-effort-select'
import './model-picker.css'

interface ModelConfiguration { value:RoleConfig; onApply:(config:RoleConfig)=>void }

export function ModelPicker({ label, value, options, disabled = false, showConnector = true, onSelect, configuration, openRequest=0 }: {
  label: string; value: {executor: ExecutorKind; model: string}; options: ModelChoice[]
  disabled?: boolean; showConnector?: boolean; onSelect: (choice: ModelChoice) => void
  configuration?:ModelConfiguration;openRequest?:number
}) {
  const [open,setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null), restoring = useRef(false)
  const id = useId()
  const current = options.find(choice => modelChoiceIsCurrent(choice,value))
  const selectedLabel = current ? modelChoiceLabel(current) : modelLabel(value.model)
  const path = `${configuration?'对话主助手 · ':''}${executorLabel(value.executor)} · ${selectedLabel}${configuration?` · 推理强度 ${effortLabel(configuration.value.effort)}`:''}`
  const unavailable = disabled || !options.length
  const lastRequest=useRef(openRequest)
  useEffect(()=>{if(openRequest!==lastRequest.current){lastRequest.current=openRequest;if(!unavailable)setOpen(true)}},[openRequest,unavailable])
  const close = useCallback(() => {restoring.current = true;setOpen(false)},[])
  useLayoutEffect(() => {
    if (!open && restoring.current && !unavailable) { trigger.current?.focus({preventScroll:true}); restoring.current = false }
  },[open,unavailable])
  useEffect(() => {if (unavailable) setOpen(false)},[unavailable])
  return <span className="model-picker">
    <button ref={trigger} type="button" className="model-picker-trigger" aria-label={label} aria-describedby={`${id}-value${configuration?` ${id}-effort`:''}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} disabled={unavailable} title={options.length ? path : `${path} · 暂无可选模型，请先配置连接器`} onClick={() => setOpen(true)}>
      {configuration&&<small className="mp-trigger-role">主助手</small>}{showConnector && <ExecutorLogo kind={value.executor}/>}<span id={`${id}-value`}>{showConnector ? `${executorLabel(value.executor).replace(/ CLI$| Agent$/,'')} · ` : ''}{selectedLabel || '选择模型'}</span>{configuration&&<small className="mp-trigger-effort" id={`${id}-effort`}>{effortLabel(configuration.value.effort)}</small>}<ChevronDown size={14}/>
    </button>
    {open && createPortal(<ModelPickerDialog id={id} label={label} value={value} options={options} trigger={trigger} configuration={configuration&&{value:configuration.value,onApply:config=>{close();configuration.onApply(config)}}} onClose={close} onSelect={choice => {close();if(!modelChoiceIsCurrent(choice,value))onSelect(choice)}}/>,document.body)}
  </span>
}

function ModelPickerDialog({id,label,value,options,trigger,onClose,onSelect,configuration}:{
  id:string;label:string;value:{executor:ExecutorKind;model:string};options:ModelChoice[]
  trigger:RefObject<HTMLButtonElement|null>;onClose:()=>void;onSelect:(choice:ModelChoice)=>void
  configuration?:ModelConfiguration
}) {
  const dialog = useRef<HTMLDialogElement>(null), search = useRef<HTMLInputElement>(null)
  const [position,setPosition] = useState({left:12,top:12})
  const [query,setQuery] = useState('')
  const groups = useMemo(() => groupModelChoices(options),[options])
  const [draftConfig,setDraftConfig]=useState(configuration?.value)
  const selection=draftConfig??value
  const current = options.find(choice => modelChoiceIsCurrent(choice,selection))
  const choose=(choice:ModelChoice)=>{if(draftConfig)setDraftConfig(configForModel(draftConfig,choice));else onSelect(choice)}
  const changed=!!draftConfig&&!!configuration&&(draftConfig.executor!==configuration.value.executor||draftConfig.model!==configuration.value.model||draftConfig.effort!==configuration.value.effort)
  const [connector,setConnector] = useState(value.executor)
  const group = groups.find(item => item.executor === connector) ?? groups[0]
  const [expanded,setExpanded] = useState(() => current ? modelFamily(current).key : group?.families[0]?.key ?? '')
  const matches = query.trim() ? options.filter(choice => modelChoiceMatches(choice,query)) : []
  const activateConnector = (kind:ExecutorKind,focusResults=false) => {
    const next=groups.find(item=>item.executor===kind)
    setConnector(kind);setExpanded(kind===value.executor&&current?modelFamily(current).key:next?.families[0]?.key??'')
    if(focusResults)requestAnimationFrame(()=>dialog.current?.querySelector<HTMLButtonElement>('.mp-results [data-mp-nav]')?.focus())
  }
  useLayoutEffect(() => {
    const surface = dialog.current, anchor = trigger.current
    if (!surface || !anchor) return
    surface.showModal()
    const a = anchor.getBoundingClientRect(), box = surface.getBoundingClientRect()
    const left = Math.max(12,Math.min(a.left,innerWidth-box.width-12))
    const top = a.bottom+8+box.height <= innerHeight-12 ? a.bottom+8 : Math.max(12,a.top-box.height-8)
    setPosition({left,top}); search.current?.focus({preventScroll:true})
    return () => surface.close()
  },[trigger])
  useEffect(() => {
    const scroll = (event:Event) => {if(!dialog.current?.contains(event.target as Node))onClose()}
    document.addEventListener('scroll',scroll,true);window.addEventListener('resize',onClose)
    return () => {document.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',onClose)}
  },[onClose])
  useLayoutEffect(() => {
    const pane=dialog.current?.querySelector<HTMLElement>('.mp-results')
    pane?.scrollTo({top:0})
    if(!query.trim())pane?.querySelector<HTMLElement>('.mp-model[aria-current=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[connector,query])
  const keyboard = (event:KeyboardEvent<HTMLDialogElement>) => {
    if(event.nativeEvent.isComposing)return
    const target = event.target as HTMLElement
    if(event.key==='Tab') {
      const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')??[]).filter(control=>control.getClientRects().length)
      const first=controls[0],last=controls.at(-1)
      if(event.shiftKey&&target===first&&last){event.preventDefault();last.focus();return}
      if(!event.shiftKey&&target===last&&first){event.preventDefault();first.focus();return}
    }
    if (target === search.current && event.key === 'Enter' && query.trim() && matches[0]) {event.preventDefault();event.stopPropagation();choose(matches[0]);return}
    if(target.tagName==='SELECT'||target.closest('.mp-configuration'))return
    if(target.closest('.mp-connectors')&&event.key==='ArrowRight'&&target.dataset.connector){event.preventDefault();event.stopPropagation();activateConnector(target.dataset.connector as ExecutorKind,true);return}
    const area = target.closest('.mp-connectors') ?? dialog.current?.querySelector('.mp-results')
    const buttons = Array.from(area?.querySelectorAll<HTMLButtonElement>('[data-mp-nav]') ?? []).filter(button => button.getClientRects().length)
    if (['ArrowDown','ArrowUp'].includes(event.key) && buttons.length) {
      event.preventDefault();event.stopPropagation()
      const index = buttons.indexOf(target as HTMLButtonElement)
      const next = index < 0 ? (event.key === 'ArrowDown' ? 0 : buttons.length-1) : (index+(event.key === 'ArrowDown'?1:-1)+buttons.length)%buttons.length
      buttons[next].focus();return
    }
    if (target !== search.current && ['Home','End'].includes(event.key) && buttons.length) {event.preventDefault();event.stopPropagation();buttons[event.key==='Home'?0:buttons.length-1].focus();return}
    const family = target.closest<HTMLElement>('.mp-family')
    if (family && event.key === 'ArrowRight' && target.hasAttribute('data-family')) {event.preventDefault();event.stopPropagation();if(expanded===target.dataset.family)family.querySelector<HTMLButtonElement>('.mp-variants button')?.focus();else setExpanded(target.dataset.family ?? '')}
    if(event.key==='ArrowLeft'&&target!==search.current){
      event.preventDefault();event.stopPropagation()
      if(family&&expanded===family.querySelector<HTMLButtonElement>('.mp-family-toggle')?.dataset.family){setExpanded('');family.querySelector<HTMLButtonElement>('.mp-family-toggle')?.focus()}
      else dialog.current?.querySelector<HTMLButtonElement>('.mp-connectors [aria-current=true]')?.focus()
    }
  }
  const choiceButton = (choice:ModelChoice, variant:boolean) => {
    const selected = modelChoiceIsCurrent(choice,selection)
    return <button type="button" key={JSON.stringify([choice.executor,choice.definition.id])} className="mp-model" data-mp-nav aria-label={`选择 ${modelChoicePath(choice)} (${choice.definition.id})`} aria-current={selected?'true':undefined} onClick={() => choose(choice)}>
      <span><b>{variant ? modelVariantLabel(choice) : modelChoiceLabel(choice)}</b><small>{query.trim() ? `${executorLabel(choice.executor)} · ` : ''}{choice.definition.id}</small>{choice.note && <em>{choice.note}</em>}</span>{selected && <Check size={17}/>}</button>
  }
  return <dialog ref={dialog} id={id} className="model-picker-dialog" style={position} aria-label={`选择${label}`} onKeyDown={keyboard} onCancel={event => {event.preventDefault();event.stopPropagation();onClose()}} onPointerDown={event => {
    if(event.target !== event.currentTarget)return
    const r=event.currentTarget.getBoundingClientRect()
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)onClose()
  }}>
    <header><div><h2>{configuration?'对话主助手':label}</h2><span>{configuration?'用于当前对话与委派；任务的规划、执行、审核由“协作分工”配置。':'按连接器和系列浏览，也可以直接搜索。'}</span></div><button type="button" aria-label="关闭模型选择" onClick={onClose}><X size={17}/></button></header>
    <label className="mp-search"><Search size={17}/><input ref={search} type="search" aria-label="搜索模型或连接器" placeholder="搜索模型、系列或连接器…" value={query} onChange={event=>setQuery(event.target.value)}/></label>
    <div className="mp-body" data-single={groups.length===1||!!query.trim()}>
      {!query.trim() && groups.length>1 && <nav className="mp-connectors" aria-label="模型连接器">{groups.map(item => <button type="button" key={item.executor} data-mp-nav data-connector={item.executor} aria-current={item.executor===group.executor?'true':undefined} aria-label={`${executorLabel(item.executor)} · ${item.count} 个模型${item.connection?` · ${item.connection.label}`:''}`} title={item.connection?.detail} onClick={() => activateConnector(item.executor)}><ExecutorLogo kind={item.executor}/><span>{executorLabel(item.executor)}{item.connection&&<small className="mp-connection-state">{item.connection.label}</small>}</span><small>{item.count}</small></button>)}</nav>}
      <div className="mp-results" aria-label={query.trim()?'模型搜索结果':'模型系列与型号'}>
        {query.trim() ? <><div className="mp-browse-heading"><h3>搜索结果</h3><span>{matches.length} 个</span></div>{matches.map(choice => choiceButton(choice,false))}{!matches.length&&<p className="mp-empty" role="status">没有匹配的模型，试试其他名称或型号。</p>}</> : group && <>
          <div className="mp-browse-heading"><h3>{executorLabel(group.executor)}</h3><span>{group.count} 个模型</span></div>
          {group.connection&&<p className="mp-connection-note" role="status">{group.connection.label} · {group.connection.detail}</p>}
          {group.families.map(family => family.choices.length===1 ? <div className="mp-single" key={family.key}>{choiceButton(family.choices[0],false)}</div> : <section className="mp-family" key={family.key}>
            <button type="button" className="mp-family-toggle" data-mp-nav data-family={family.key} aria-expanded={expanded===family.key} aria-controls={`${id}-family-${encodeURIComponent(family.key)}`} onClick={() => setExpanded(expanded===family.key?'':family.key)}><ChevronRight size={15}/><span><b>{family.label}</b>{family.namespace&&<small>{family.namespace}</small>}</span><small>{family.choices.length}</small></button>
            {expanded===family.key&&<div className="mp-variants" id={`${id}-family-${encodeURIComponent(family.key)}`} role="group" aria-label={`${family.namespace?`${family.namespace} · `:''}${family.label} 型号`}>{family.choices.map(choice=>choiceButton(choice,true))}</div>}
          </section>)}
        </>}
      </div>
    </div>
    {draftConfig&&<div className="mp-configuration"><div><b>1. 型号</b><span title={`${executorLabel(draftConfig.executor)} · ${current?modelChoiceLabel(current):modelLabel(draftConfig.model)}`}>{current?modelChoiceLabel(current):modelLabel(draftConfig.model)}</span></div><label><b>2. 推理强度</b><ModelEffortSelect label="主助手推理强度（effort level）" executor={draftConfig.executor} definition={current?.definition} value={draftConfig.effort} onChange={effort=>setDraftConfig({...draftConfig,effort})}/></label></div>}
    <footer><span>{configuration?(current?'选择型号和强度后点“应用”；只影响本对话后续消息。':'当前型号不在目录中，保留原配置；选择其他型号后才会更改。'):current?'选择具体型号后应用 · Esc 关闭':'当前配置未包含在此目录中；选择具体型号后才会更改。'}</span>{configuration&&draftConfig&&<button type="button" className="primary" disabled={!changed} onClick={()=>configuration.onApply(draftConfig)}>应用</button>}</footer>
  </dialog>
}

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelPicker } from '../src/renderer/src/model-picker'
import { defaultSettings } from '../src/main/storage/database'
import { ModelEffortSelect } from '../src/renderer/src/model-effort-select'
import type { RoleConfig } from '../src/shared/contracts'
import { configForModel, describeModelChoice, modelEfforts, groupModelChoices, modelChoiceIsCurrent, modelChoiceLabel, modelChoiceMatches, modelChoicePath, modelFamily, modelVariantLabel, type ModelChoice } from '../src/renderer/src/model-options'

const choice=(executor:ModelChoice['executor'],id:string,label=id):ModelChoice=>({executor,definition:{id,label,efforts:['medium'],source:'discovered'}})
const codex=[choice('codex','gpt-6.1-sol','GPT-6.1 Sol'),choice('codex','gpt-6.1-astra','GPT-6.1 Astra'),choice('codex','gpt-6.2-sol','GPT-6.2 Sol')]

describe('hierarchical model choices',()=>{
  it('distinguishes missing clients, signed-in accounts and historical model checks without promising current availability', () => {
    const settings = defaultSettings('/repo'), definition = codex[0].definition
    expect(describeModelChoice(settings, [{ kind: 'codex', installed: false, executable: 'codex', version: '', authenticationMessage: '' }], null, 'codex', definition).connection?.label).toBe('未安装')
    const capabilities = [{ kind: 'codex' as const, installed: true, authenticated: true, executable: 'codex', version: '', authenticationMessage: '' }]
    const choice = describeModelChoice(settings, capabilities, null, 'codex', definition)
    expect(choice.connection?.label).toBe('已登录'); expect(choice.note).toContain('模型待检测')
    expect(groupModelChoices([choice])[0].connection?.detail).toContain('单独检测')
  })
  it('groups actual connector catalogs and series without inventing variants',()=>{
    const tree=groupModelChoices([...codex,choice('claude','claude-opus','Claude Opus（别名）')])
    expect(tree.map(group=>[group.executor,group.count])).toEqual([['codex',3],['claude',1]])
    expect(tree[0].families.map(family=>[family.label,family.choices.map(item=>item.definition.id)])).toEqual([['GPT-6.1',['gpt-6.1-sol','gpt-6.1-astra']],['GPT-6.2',['gpt-6.2-sol']]])
    expect(tree[0].families[0].choices[0]).toBe(codex[0])
    expect(tree[0].families[1].choices).toHaveLength(1)
  })
  it('preserves provider namespaces and exact selection IDs',()=>{
    const entries=[choice('opencode','openai/gpt-6.1-sol'),choice('opencode','openai/gpt-6.1-astra'),choice('opencode','other/gpt-6.1-sol')]
    const families=groupModelChoices(entries)[0].families
    expect(families).toHaveLength(2)
    expect(families.map(f=>f.namespace)).toEqual(['openai','other'])
    expect(families.flatMap(f=>f.choices).map(c=>c.definition.id)).toEqual(entries.map(c=>c.definition.id))
    expect(modelVariantLabel(entries[0])).toBe('sol')
  })
  it('recognizes Claude, Gemini, DeepSeek and GLM families while retaining aliases',()=>{
    expect(['claude-opus-4-5','claude-3-5-sonnet','gemini-3.5-flash','deepseek-v4.1-flash','glm-5.3-flash'].map(id=>modelFamily(choice('opencode',id)).label)).toEqual(['Claude Opus','Claude Sonnet','Gemini 3.5','DeepSeek V4.1','GLM-5.3'])
    expect(modelVariantLabel(codex[1])).toBe('Astra')
    expect(modelVariantLabel(choice('codex','gpt-6.1-sol','GPT-6.10 Preview'))).toBe('GPT-6.10 Preview')
    expect(modelVariantLabel(choice('codex','gpt-6.1-sol','公司常用模型'))).toBe('公司常用模型')
  })
  it('keeps unknown models and native configuration choices discoverable',()=>{
    const unknown=choice('custom','opaque:id','私有部署 A')
    expect(modelFamily(unknown).label).toBe('其他模型')
    expect(modelChoiceLabel(unknown)).toBe('私有部署 A')
    expect(modelChoiceLabel(choice('antigravity','connector-default'))).toBe('当前模型（原生配置）')
    expect(modelFamily(choice('zcode','native-default')).label).toBe('原生配置')
  })
  it('groups API models by actual remote identity while selecting the saved profile ID',()=>{
    const api=choice('custom','profile:company','公司模型');api.definition.remoteModel='openai/gpt-6.1-sol'
    expect(modelFamily(api)).toMatchObject({label:'GPT-6.1',namespace:'openai'})
    expect(modelChoiceMatches(api,'gpt6.1 sol')).toBe(true)
    expect(groupModelChoices([api])[0].families[0].choices[0].definition.id).toBe('profile:company')
    expect(modelVariantLabel(api)).toBe('公司模型')
  })
  it('searches connectors, labels, series and exact IDs without separator sensitivity',()=>{
    expect(modelChoiceMatches(codex[0],'codex gpt6.1 sol')).toBe(true)
    expect(modelChoiceMatches(codex[0],'Codex-GPT6.1-Sol')).toBe(true)
    expect(modelChoiceMatches(codex[0],'astra')).toBe(false)
    expect(modelChoiceMatches(choice('opencode','openai/gpt-6.1-sol'),'openai/gpt6.1/sol')).toBe(true)
    expect(modelChoiceMatches(choice('custom','opaque','私有部署 A'),'私有 部署')).toBe(true)
    expect(modelChoicePath(codex[0])).toBe('Codex CLI · GPT-6.1 Sol')
  })
  it('retains preference order within each family and removes duplicate identities',()=>{
    const ordered=[codex[1],codex[0],codex[1],codex[2]]
    expect(groupModelChoices(ordered)[0].families[0].choices).toEqual([codex[1],codex[0]])
    expect(groupModelChoices(ordered)[0].count).toBe(3)
  })
  it('preserves missing current selections without generating a selectable phantom model',()=>{
    const html=renderToStaticMarkup(createElement(ModelPicker,{label:'主助手模型',value:{executor:'codex',model:'retired-model'},options:codex,onSelect:()=>{}}))
    expect(html).toContain('retired-model')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('<option')
    expect(groupModelChoices(codex)[0].count).toBe(3)
  })
  it('treats a repeated selection as unchanged while keeping connector identity distinct',()=>{
    const current={executor:'codex' as const,model:'gpt-6.1-sol'}
    expect(modelChoiceIsCurrent(codex[0],current)).toBe(true)
    expect(modelChoiceIsCurrent(codex[1],current)).toBe(false)
    expect(modelChoiceIsCurrent(choice('opencode',current.model),current)).toBe(false)
  })
  it('disables an empty catalog and an explicitly locked selector',()=>{
    const props={label:'模型',value:{executor:'codex' as const,model:'current'},onSelect:()=>{}}
    expect(renderToStaticMarkup(createElement(ModelPicker,{...props,options:[]}))).toContain('disabled=""')
    expect(renderToStaticMarkup(createElement(ModelPicker,{...props,options:codex,disabled:true}))).toContain('disabled=""')
  })
  it('keeps the assistant role, model and effort in one composer entry',()=>{
    const value:RoleConfig={executor:'codex',model:'gpt-6.1-sol',effort:'xhigh',prompt:'',skillMode:'auto',skills:[]}
    const html=renderToStaticMarkup(createElement(ModelPicker,{label:'主助手模型',value,options:codex,onSelect:()=>{},configuration:{value,onApply:()=>{}}}))
    expect(html).toContain('mp-trigger-role');expect(html).toContain('主助手');expect(html).toContain('mp-trigger-effort');expect(html).toContain('xhigh')
    expect(html.match(/<button/g)).toHaveLength(1)
    expect(html).not.toContain('<select')
  })
})

describe('model reasoning effort',()=>{
  const config:RoleConfig={executor:'codex',model:'gpt-6.1-sol',effort:'high',prompt:'保持现有约束',skills:['required-skill'],skillMode:'explicit'}
  it('lists catalog levels without inventing fallbacks and delegates native reasoning to the client',()=>{
    const selected=choice('codex','gpt-6.1-sol');selected.definition.efforts=['high','xhigh','high','max']
    expect(modelEfforts('codex',selected.definition)).toEqual(['high','xhigh','max'])
    expect(modelEfforts('custom')).toEqual([])
    expect(modelEfforts('opencode',selected.definition)).toEqual(['default'])
  })
  it('preserves compatible effort and role fields on model changes, falling back only when required',()=>{
    const selected=choice('codex','gpt-6.1-astra');selected.definition.efforts=['medium','high','xhigh']
    expect(configForModel(config,selected)).toEqual({...config,model:selected.definition.id})
    expect(configForModel({...config,effort:'max'},selected).effort).toBe('medium')
    selected.definition.efforts=['low'];expect(configForModel(config,selected).effort).toBe('low')
    expect(configForModel(config,{...selected,executor:'antigravity'}).effort).toBe('default')
  })
  it('renders only advertised effort levels and keeps a missing current value visible',()=>{
    const selected=choice('codex','gpt-6.1-sol');selected.definition.efforts=['low','high']
    const html=renderToStaticMarkup(createElement(ModelEffortSelect,{label:'主助手推理强度',executor:'codex',definition:selected.definition,value:'max',onChange:()=>{}}))
    expect(html).toContain('value="low"');expect(html).toContain('value="high"')
    expect(html).not.toContain('value="medium"')
    expect(html).toContain('disabled="" selected="">max（当前配置）')
  })
  it('locks native and single-level choices while allowing an obsolete value to be repaired',()=>{
    const props={label:'主助手推理强度',executor:'codex' as const,value:'low' as const,onChange:()=>{}}
    const definition={...codex[0].definition,efforts:['low' as const]}
    expect(renderToStaticMarkup(createElement(ModelEffortSelect,{...props,definition}))).toContain('disabled=""')
    const repair=renderToStaticMarkup(createElement(ModelEffortSelect,{...props,definition,value:'high'}))
    expect(repair).not.toMatch(/<select[^>]*disabled=/)
    const native=renderToStaticMarkup(createElement(ModelEffortSelect,{...props,executor:'antigravity',value:'default'}))
    expect(native).toContain('原生默认');expect(native).toMatch(/<select[^>]*disabled=/)
    const missing=renderToStaticMarkup(createElement(ModelEffortSelect,props))
    expect(missing).toMatch(/<select[^>]*disabled=/);expect(missing).toContain('当前配置')
  })
})

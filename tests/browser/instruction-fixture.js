// Opt-in renderer-only scenario. No native connector, file write or model invocation occurs.
if(new URLSearchParams(location.search).has('instruction-flow')){
  const params=new URLSearchParams(location.search),key=`foreman:instruction-fixture:${params.get('case')??'default'}`,clone=structuredClone
  let state=null
  try{state=JSON.parse(localStorage.getItem(key)??'null')}catch{}
  const persist=()=>localStorage.setItem(key,JSON.stringify(state))
  const stamp=()=>new Date().toISOString()
  const detail=()=>clone({conversation:state.conversation,turns:state.turns,runs:state.runs,revisions:Object.fromEntries(state.runs.map(run=>[run.id,run.updatedAt])),jobs:[],workers:[{id:'default',label:'默认执行者',config:settings.roles.implementer}],usage:{modelCalls:state.turns.length,activeCalls:0,tokens:0,costUsd:0,unknownTokenCalls:0,unknownCostCalls:0,tasks:state.runs.length}})
  const create=()=>{state={conversation:{id:crypto.randomUUID(),workspace:settings.workspace,title:'新对话',model:clone(settings.roles.planner),createdAt:stamp(),updatedAt:stamp(),policy:{maxConcurrentRuns:2,maxTasks:20,maxModelCalls:80},policyVersion:0,sourceVersion:0},turns:[],runs:[]};persist();return detail()}
  window.foreman.listConversations=async workspace=>state&&state.conversation.workspace===workspace?[clone(state.conversation)]:[]
  window.foreman.createConversation=async()=>create()
  window.foreman.getConversation=async()=>detail()
  window.foreman.listRuns=async()=>clone(state?.runs??[])
  window.foreman.setConversationModel=async(_id,model)=>{state.conversation.model=clone(model);state.conversation.updatedAt=stamp();persist();return detail()}
  window.foreman.sendConversationMessage=async input=>{
    if(!state)create()
    for(const turn of state.turns)if(turn.instructionProposal?.state==='pending'){turn.instructionProposal.state='superseded';turn.version++}
    const clarify=state.turns.length===0||input.mode==='discuss'
    const turn={...input,id:crypto.randomUUID(),status:'completed',version:1,model:clone(state.conversation.model),createdAt:stamp(),updatedAt:stamp(),response:clarify?'先补充影响结果的信息，再整理执行指令。':'执行指令已整理，请检查目标、约束和验收要求后确认。'}
    if(clarify)turn.clarification={questions:['希望修改哪个具体行为？','需要保留哪些约束，怎样判断修改完成？']}
    else turn.instructionProposal={kind:'single',state:'pending',tasks:[{title:'修复项目搜索体验',objective:'目标：搜索当前项目中的文件和对话。\n约束：保留现有导航与项目树。\n验收：输入关键字后可用键盘和鼠标选择结果，空结果有明确说明。',workflow:'standard',files:[]}],roles:clone(settings.roles),execution:clone(settings.execution),settingsHash:'fixture-only',sourceVersion:0}
    state.turns.push(turn);persist();return detail()
  }
  window.foreman.commandConversationInstructions=async(_id,command)=>{
    const turn=state.turns.find(turn=>turn.id===command.turnId),proposal=turn.instructionProposal
    if(params.has('instruction-fail')&&command.type==='approve')throw Error('任务分工已变化（测试场景），请重新整理指令后确认。')
    if(proposal.state!=='pending'||turn.version!==command.version)throw Error('执行指令已变化')
    if(command.type==='dismiss')proposal.state='dismissed'
    else if(command.type==='clarify'){proposal.state='clarifying';proposal.tasks=proposal.tasks.map((task,index)=>({...task,...command.tasks[index]}))}
    else{proposal.state='approved';proposal.tasks=proposal.tasks.map((task,index)=>({...task,...command.tasks[index]}));const task=proposal.tasks[0],run={id:crypto.randomUUID(),workspace:settings.workspace,title:task.title,objective:task.objective,workflow:task.workflow,status:'queued',resolution:'open',createdAt:stamp(),updatedAt:stamp(),reviewAttempt:0,executionModels:clone(proposal.roles)};state.runs.push(run);turn.runId=run.id;turn.response='已确认执行指令并委派任务。'}
    turn.version++;persist();return detail()
  }
  window.foreman.getConversationActivities=async()=>({goals:[],github:{enabled:false,checkedAt:stamp()},events:[],candidates:{runs:[],goals:[]}})
  const baseGetRun=window.foreman.getRun
  window.foreman.getRun=async id=>state?.runs.some(run=>run.id===id)?{run:clone(state.runs.find(run=>run.id===id)),events:[]}:baseGetRun(id)
}

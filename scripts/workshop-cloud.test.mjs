import {relay} from './workshop-cloud.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
for(const mode of ['pass','retry','closed','other','stale','spoof','limit','changed','no-key','network','react']) test(mode,async()=>{
  const env={GITHUB_REPOSITORY:'me/repo',GITHUB_RUN_ATTEMPT:'1',GH_WORKSHOP:'git',CURSOR_API_KEY:'agent',REVIEW_TOKEN:'person'}
  if(mode==='no-key') delete env.CURSOR_API_KEY
  const bot={login:'chatgpt-codex-connector[bot]',type:'Bot'}
  const event={action:'opened',sender:{login:'me'},issue:{number:1,user:{login:mode==='other'?'other':'me'},title:'[CoCu] hello',body:'test',created_at:'01'},repository:{full_name:'me/repo',owner:{login:'me'},default_branch:'main'}}
  let fixes=0, agents=0, reviews=0, calls=0, notes=[], polls=0
  const api=async(url,init)=>{
    calls++
    const path=new URL(url).pathname.replace('/repos/me/repo','')
    const data=init.body && JSON.parse(init.body)
    const response=value=>({ok:true,json:async()=>value})
    assert.equal(init.headers.Authorization,'Bearer '+(path.startsWith('/v1')?'agent':path==='/issues/2/comments'?'person':'git'))
    if(path==='/issues/1/comments'){notes.push(data.body);return response({})}
    if(path==='/issues/1')return response({state:mode==='closed'?'closed':'open'})
    if(path==='/v1/agents'){agents++;if(mode==='network')throw Error('offline');return response({agent:{id:'a'},run:{id:'r'}})}
    if(path==='/v1/agents/a/runs/r')return response({status:'FINISHED',git:{branches:[{prUrl:'https://github.com/me/repo/pull/2'}]}})
    if(path==='/pulls/2')return response({state:'open',head:{sha:mode==='changed'&&reviews?'changed':'h'+fixes,repo:{full_name:'me/repo'},ref:'branch'},base:{ref:'main'},created_at:'02'})
    if(path==='/issues/2/comments'){reviews++;assert.match(data.body,/^@codex review/);return response({id:9,created_at:'03'})}
    if(path==='/pulls/2/reviews'){
      polls++
      if(mode==='react')return response([])
      return response([{user:mode==='spoof'&&polls===1?{...bot,type:'User'}:bot,commit_id:mode==='stale'&&polls===1?'old':'h'+fixes,id:10,submitted_at:'04',state:'COMMENTED'}])
    }
    if(path==='/issues/comments/9/reactions')return response(mode==='react'?[{user:bot,content:'+1'}]:[])
    if(path==='/pulls/2/reviews/10/comments')return response(mode==='limit'||(mode==='retry'&&!fixes)?[{body:'fix'}]:[])
    if(path==='/v1/agents/a/runs'){fixes++;return response({run:{id:'r'}})}
    throw Error(path)
  }
  const result=relay(event,env,api,async()=>{})
  if(['closed','other','limit','changed','no-key','network'].includes(mode)) await assert.rejects(result)
  else {await result;assert.match(notes.at(-1),/未合并/)}
  if(mode==='other')assert.equal(calls,0)
  if(['closed','no-key'].includes(mode))assert.equal(agents,0)
  if(mode==='network')assert.equal(agents,1)
  if(['stale','spoof'].includes(mode))assert.equal(polls,2)
  assert.equal(fixes,mode==='limit'?3:mode==='retry'?1:0)
})

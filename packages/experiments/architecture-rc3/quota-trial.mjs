// Laboratory only. Keep the generated JS and production modules unchanged.
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
assert.equal(
  process.env.RESERVE_TEST_PG,
  'postgres://postgres:local@127.0.0.1:25432/reserve_contract',
)
const url = new URL('../../recurrence/postgres-batch.js', import.meta.url).href
registerHooks({
  load(file, ctx, next) {
    if (file !== url) return next(file, ctx)
    let src = readFileSync(new URL(url), 'utf8')
    function patch(before, after) {
      assert.equal(src.split(before).length, 2)
      src = src.replace(before, () => after)
    }
    patch(
      'const locked = new Set();',
      `
 const mode = process.env.RC3_QUOTA_MODE || 'local'
 const locked = new Set()
 let activity, actor, readAt
 `,
    )
    patch(
      'return await work(writer);',
      `
 // Only the create path, only this fixed PostgreSQL batch writer.
 if(mode !== 'rc3' && !series && tx.ownerActivity){
   let ownerLock
   writer.lockKey=async (kind,key)=>{
     check()
     await tx.lockKey(kind,key)
     if(kind==='owner') ownerLock=key
   }
   writer.ownerActivity=async (owner,now)=>{
     check()
     if(mode==='project' || ownerLock!==owner) return tx.ownerActivity(owner,now)
     if(!activity || actor!==owner || now<readAt){
       activity = await tx.ownerActivity(owner,now)
       actor=owner
       readAt=now
     }
     return activity
   }
   writer.save=async claim=>{
     check()
     await tx.save(claim)
     if(claim.revision===1 && activity && actor===claim.actor && ownerLock===actor){
       const {id,status,expiresAt,lines}=claim
       activity.push({id,status,expiresAt,lines:lines.map(({endTime})=>({endTime}))})
     }else activity=undefined
   }
 }
 return await work(writer)
 `,
    )
    return { format: 'module', source: src, shortCircuit: true }
  },
})

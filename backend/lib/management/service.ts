import { randomUUID } from 'crypto'
import bcrypt from 'bcryptjs'
import { pool } from '../db'
import { allowedBranches,audit,jsonValue,ManagementError,managementRoles,requireControl,requireDirectorOrControl,transaction,type ManagementContext } from './access'
import { calculatePay,validatePolicy,validDate,stableJson,type CustomerDay } from './calculations'
import { finance } from './finance'
import { attributionExpression,attributionJoins } from './attribution'
import { inviteAppUsers,TEMP_PASSWORD_DAYS } from '../app/invite'
import { generateTempPassword,hashPassword,normalizePhone,toWhatsAppNumber } from '../app/security'

type Row=Record<string,unknown>
const dateOnly=(value:unknown)=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10)
const id=(value:unknown)=>{
 if(typeof value!=='string'||!value||value.length>64)throw new ManagementError('Invalid reference')
 return value
}
const amount=(value:unknown)=>{
 const n=Number(value);if(value==null||value===''||!Number.isFinite(n)||n<0||n>1e12)throw new ManagementError('Invalid amount');return Math.round(n*100)/100
}
const text=(value:unknown,max=255)=>{if(typeof value!=='string'||!value.trim()||value.length>max)throw new ManagementError('Required text is missing or too long');return value.trim()}
const optText=(value:unknown,max=500)=>{if(value===undefined||value===null||value==='')return null;if(typeof value!=='string')throw new ManagementError('Invalid text value');const s=value.trim();if(s.length>max)throw new ManagementError('Text is too long');return s||null}
function period(start:unknown,end:unknown){
 const a=validDate(start),b=validDate(end)
 if(a>b||a.slice(0,7)!==b.slice(0,7)||!a.endsWith('-01')||new Date(new Date(b+'T00:00:00Z').getTime()+86400000).getUTCDate()!==1)throw new ManagementError('Select one complete calendar month')
 return {start:a,end:b}
}
export async function employee(ctx:ManagementContext,userId:string){
 const {rows}=await ctx.client.query<Row>('SELECT a.*,u.name,u.email,u.is_active FROM management_access a JOIN users u ON u.id=a.user_id WHERE a.user_id=?',[userId])
 if(!rows.length)throw new ManagementError('Management employee not found',404)
 if(ctx.platform==='employee' && ctx.userId!==userId){
  if(ctx.role==='field_officer')throw new ManagementError('Employee access denied',403)
  const branches=await allowedBranches(ctx)
  if(rows[0].scope_type!=='branch'||!branches.includes(String(rows[0].scope_id)))throw new ManagementError('Employee outside assigned scope',403)
 }
 return rows[0]
}
export async function creditedSales(ctx:ManagementContext,userId:string,start:string,end:string){
 const creditedUser=await attributionExpression(ctx)
 const joins=await attributionJoins(ctx)
 // Restates the original invoice month using its current non-cancelled net sold quantities.
 const {rows}=await ctx.client.query<Row>(`SELECT COALESCE(SUM((s.quantity-s.returned_quantity)*s.unit_selling_price),0) sales,
  COALESCE(SUM(CASE WHEN s.cost_known=0 THEN s.quantity-s.returned_quantity ELSE 0 END),0) unknown_cost
  FROM invoices i ${joins} JOIN sale_batch_allocations s ON s.invoice_id=i.id
  WHERE ${creditedUser}=? AND i.status NOT IN ('draft','held','cancelled') AND i.created_at>=CONVERT_TZ(?,'+05:30','+00:00') AND i.created_at<CONVERT_TZ(DATE_ADD(?,INTERVAL 1 DAY),'+05:30','+00:00')`,[userId,start,end])
 return Number(rows[0].sales)
}
export async function estimate(ctx:ManagementContext,userId:string,start:string,end:string){
 const access=await employee(ctx,userId)
 const p=await ctx.client.query<Row>(`SELECT * FROM management_policies WHERE role_code=? AND (user_id IS NULL OR user_id=?) AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY (user_id IS NOT NULL) DESC,effective_from DESC`,[access.role_code,userId,start,end])
 if(!p.rows.length)return {configured:false,reason:'No salary policy covers this complete month'}
 if(p.rows.length>1&&p.rows[0].user_id===p.rows[1].user_id)throw new ManagementError('Overlapping salary policies; review configuration')
 const target=await ctx.client.query<Row>("SELECT * FROM management_targets WHERE user_id=? AND period_start=? AND status='active' AND active_from<=? AND (active_to IS NULL OR active_to>=?)",[userId,start,end,start])
 const activities=await ctx.client.query<Row>("SELECT activity_date,customer_id FROM management_customer_activity WHERE user_id=? AND status='valid' AND activity_date BETWEEN ? AND ? ORDER BY activity_date,customer_id",[userId,start,end])
 const dayMap=new Map<string,string[]>()
 for(const row of activities.rows){const date=dateOnly(row.activity_date);dayMap.set(date,[...(dayMap.get(date)||[]),String(row.customer_id)])}
 const customerDays:CustomerDay[]=[...dayMap].map(([date,validCustomerIds])=>({date,validCustomerIds}))
 const salesStart=target.rows.length?dateOnly(target.rows[0].active_from):start
 const salesEnd=target.rows[0]?.active_to?dateOnly(target.rows[0].active_to):end
 const result=calculatePay(jsonValue(p.rows[0].policy),{eligibleSales:await creditedSales(ctx,userId,salesStart,salesEnd),target:target.rows.length?Number(target.rows[0].amount):null,customerDays,periodStart:start,periodEnd:end},String(access.role_code))
 return {...result,policyId:p.rows[0].id,policySnapshot:jsonValue(p.rows[0].policy)}
}
export async function readManagement(ctx:ManagementContext,resource:string,query:URLSearchParams){
 if(resource==='finance')return finance(ctx,query)
 if(resource==='me')return {userId:ctx.userId,name:ctx.name,email:ctx.email,role:ctx.role,platform:ctx.platform,scopeType:ctx.scopeType,scopeId:ctx.scopeId}
 if(resource==='locations'){
  const ids=await allowedBranches(ctx)
  if(!ids.length)return {branches:[],regions:[],zones:[]}
  const branches=(await ctx.client.query<Row>(`SELECT b.id,b.name,r.id region_id,r.zone_id FROM branches b LEFT JOIN management_branch_regions br ON br.branch_id=b.id LEFT JOIN regions r ON r.id=br.region_id WHERE b.id IN (${ids.map(()=>'?').join(',')})`,ids)).rows
  const regions=(await ctx.client.query<Row>('SELECT id,name FROM regions')).rows.filter(r=>branches.some(b=>b.region_id===r.id))
  const zones=(await ctx.client.query<Row>('SELECT id,name FROM zones')).rows.filter(z=>branches.some(b=>b.zone_id===z.id))
  return {branches,regions,zones}
 }
 if(resource==='estimate'){
  const userId=ctx.platform==='employee'?ctx.userId:id(query.get('userId'))
  const dates=period(query.get('from'),query.get('to'));return estimate(ctx,userId,dates.start,dates.end)
 }
 if(resource==='payroll' && ctx.platform==='employee')return (await ctx.client.query<Row>('SELECT * FROM management_payroll WHERE user_id=? ORDER BY period_start DESC LIMIT 120',[ctx.userId])).rows
 if(resource==='targets' && ctx.platform==='employee')return (await ctx.client.query<Row>('SELECT * FROM management_targets WHERE user_id=? ORDER BY period_start DESC LIMIT 120',[ctx.userId])).rows
 if(resource==='activities' && ctx.platform==='employee')return (await ctx.client.query<Row>('SELECT a.*,c.name FROM management_customer_activity a JOIN customers c ON c.id=a.customer_id WHERE a.user_id=? ORDER BY a.activity_date DESC LIMIT 500',[ctx.userId])).rows
 requireControl(ctx)
 const queries:Record<string,string>={
  users:'SELECT u.id,u.name,u.email,u.is_active,a.role_code,a.platform,a.status,a.scope_type,a.scope_id,a.manager_user_id FROM users u LEFT JOIN management_access a ON a.user_id=u.id ORDER BY u.name LIMIT 1000',
  policies:'SELECT * FROM management_policies ORDER BY effective_from DESC LIMIT 500',
  targets:'SELECT t.*,u.name FROM management_targets t JOIN users u ON u.id=t.user_id ORDER BY period_start DESC LIMIT 1000',
  payroll:'SELECT p.*,COALESCE(u.name,p.employee_name) name FROM management_payroll p LEFT JOIN users u ON u.id=p.user_id ORDER BY period_start DESC LIMIT 1000',
  activities:'SELECT a.*,c.name,u.name employee_name FROM management_customer_activity a JOIN customers c ON c.id=a.customer_id JOIN users u ON u.id=a.user_id ORDER BY a.created_at DESC LIMIT 1000',
  audit:'SELECT id,actor_id,action,entity_id,details,created_at FROM management_audit ORDER BY created_at DESC,id DESC LIMIT 500',
  branches:'SELECT b.id,b.name,br.region_id FROM branches b LEFT JOIN management_branch_regions br ON br.branch_id=b.id WHERE b.is_active=1 ORDER BY b.name',
  regions:'SELECT id,name,zone_id FROM regions WHERE is_active=1 ORDER BY name',
  zones:'SELECT id,name FROM zones WHERE is_active=1 ORDER BY name',
  settings:'SELECT * FROM management_settings',
  expenses:'SELECT e.id,e.description,e.amount,e.branch_id,f.classification,f.payroll_id FROM expenses e LEFT JOIN management_finance_classifications f ON f.source_type=\'expense\' AND f.source_id=e.id ORDER BY e.created_at DESC LIMIT 500',
  capital:'SELECT c.*,f.classification FROM capital_transactions c LEFT JOIN management_finance_classifications f ON f.source_type=\'capital\' AND f.source_id=c.id ORDER BY c.transaction_date DESC LIMIT 500',
  sales:'SELECT i.id,i.invoice_number,i.branch_id,i.created_at,a.user_id FROM invoices i LEFT JOIN management_attributions a ON a.invoice_id=i.id WHERE i.status NOT IN (\'draft\',\'held\',\'cancelled\') ORDER BY i.created_at DESC LIMIT 500',
  commissions:'SELECT id,branch_id,total_commission,status,created_at FROM commission_ledger ORDER BY created_at DESC LIMIT 500',
 }
 if(!queries[resource])throw new ManagementError('Resource not found',404)
 return (await ctx.client.query<Row>(queries[resource])).rows
}
export async function writeManagement(ctx:ManagementContext,resource:string,body:Row){
 if(resource==='register-customer' && ctx.platform==='employee' && ctx.role==='field_officer')return registerCustomer(ctx,body)
 if(resource==='customer-status')return toggleCustomerStatus(ctx,body)
 if(resource==='staff-status')return toggleStaffStatus(ctx,body)
 if(resource==='customer-credentials')return createCustomerCredentials(ctx,body)
 if(resource==='app-user-reset-password')return resetAppUserPassword(ctx,body)
 if(resource==='staff-reset-credentials')return resetStaffCredentials(ctx,body)
 if(resource==='target')return saveTarget(ctx,body)
 requireControl(ctx)
 return transaction(ctx.client,async()=>{
  // Serializes empty-range policy inserts and concurrent hierarchy/approval edits.
  await ctx.client.query("SELECT id FROM management_settings WHERE id='enabled' FOR UPDATE")
  if(resource==='access'){
   const userId=id(body.userId),role=text(body.role),status=text(body.status),scopeType=text(body.scopeType),scopeId=body.scopeId?id(body.scopeId):null
   if(!managementRoles.includes(role as typeof managementRoles[number])||!['active','inactive','suspended'].includes(status)||!['company','branch','region','zone'].includes(scopeType))throw new ManagementError('Invalid role, status or scope')
   const user=(await ctx.client.query<Row>('SELECT u.id,r.permissions FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=? FOR UPDATE',[userId])).rows[0]
   if(!user)throw new ManagementError('User not found',404)
   if(jsonValue<Record<string,boolean>>(user.permissions).all)throw new ManagementError('Use a dedicated management account, not the Company Admin account')
   await ctx.client.query("INSERT IGNORE INTO roles (id,name,permissions,is_system) VALUES ('management-web-only','Management Web Only','{}',1)")
   // Management platform assignment explicitly removes desktop operational privileges.
   await ctx.client.query("UPDATE users SET role_id='management-web-only' WHERE id=?",[userId])
   const scopeTables:Record<string,string>={branch:'branches',region:'regions',zone:'zones'}
   if(scopeType!=='company' && (!scopeId||!(await ctx.client.query(`SELECT id FROM ${scopeTables[scopeType]} WHERE id=? AND is_active=1`,[scopeId])).rows.length))throw new ManagementError('Select an active assigned location')
   if(role==='field_officer'&&scopeType!=='branch')throw new ManagementError('Field Officer must have a branch')
   const manager=body.managerUserId?id(body.managerUserId):null
   const visited=new Set([userId]);let cursor=manager
   while(cursor){
    if(visited.has(cursor))throw new ManagementError('Reporting hierarchy cannot contain a cycle')
    visited.add(cursor)
    const next=(await ctx.client.query<Row>('SELECT manager_user_id FROM management_access WHERE user_id=?',[cursor])).rows[0]
    if(!next)throw new ManagementError('Reporting manager not found')
    cursor=next.manager_user_id?String(next.manager_user_id):null
   }
   await ctx.client.query(`INSERT INTO management_access (user_id,role_code,platform,status,scope_type,scope_id,manager_user_id) VALUES (?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE role_code=VALUES(role_code),platform=VALUES(platform),status=VALUES(status),scope_type=VALUES(scope_type),scope_id=VALUES(scope_id),manager_user_id=VALUES(manager_user_id),session_version=session_version+1`,[userId,role,role==='director'?'director':'employee',status,scopeType,scopeId,manager])
   await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[userId])
   await audit(ctx,'ACCESS_UPDATED',userId,{role,status,scopeType,scopeId,manager});return {userId}
  }
  if(resource==='create-user'){
   const name=text(body.name),email=text(body.email).toLowerCase(),password=text(body.password,256)
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||password.length<12)throw new ManagementError('Use a valid email and password of at least 12 characters')
   const existing=(await ctx.client.query<Row>('SELECT u.id,r.permissions FROM users u JOIN roles r ON r.id=u.role_id WHERE LOWER(u.email)=?',[email])).rows[0]
   if(existing){
    if(jsonValue<Record<string,boolean>>(existing.permissions).all)throw new ManagementError('Use a dedicated management account, not the Company Admin account')
    const existingId=String(existing.id)
    await ctx.client.query('UPDATE users SET name=?, password_hash=?, is_active=1 WHERE id=?',[name,await bcrypt.hash(password,12),existingId])
    await ctx.client.query('UPDATE management_access SET session_version=session_version+1 WHERE user_id=?',[existingId])
    await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[existingId])
    await audit(ctx,'USER_UPDATED',existingId,{name,email})
    return {userId:existingId}
   }
   const userId=randomUUID(),roleId='management-web-only'
   await ctx.client.query("INSERT IGNORE INTO roles (id,name,permissions,is_system) VALUES (?, 'Management Web Only', '{}',1)",[roleId])
   await ctx.client.query('INSERT INTO users (id,name,email,password_hash,role_id,is_active) VALUES (?,?,?,?,?,1)',[userId,name,email,await bcrypt.hash(password,12),roleId])
   await audit(ctx,'USER_CREATED',userId,{name,email});return {userId}
  }
  if(resource==='revoke'||resource==='reset-password'||resource==='update-user'){
   const userId=id(body.userId)
   const targetUser=(await ctx.client.query<Row>('SELECT u.id,u.name,u.email,r.permissions FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?',[userId])).rows[0]
   if(!targetUser)throw new ManagementError('User not found',404)
   if(jsonValue<Record<string,boolean>>(targetUser.permissions).all)throw new ManagementError('Use a dedicated management account, not the Company Admin account')
   if(resource==='update-user'||resource==='reset-password'){
    const updates:string[]=[],params:any[]=[]
    if(body.name){updates.push('name=?');params.push(text(body.name))}
    if(body.email){
     const email=text(body.email).toLowerCase()
     if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new ManagementError('Use a valid email address')
     const dup=(await ctx.client.query<Row>('SELECT id FROM users WHERE email=? AND id!=?',[email,userId])).rows[0]
     if(dup)throw new ManagementError('Email address is already in use by another account',409)
     updates.push('email=?');params.push(email)
    }
    if(body.password){
     const password=text(body.password,256)
     if(password.length<12)throw new ManagementError('Password must have at least 12 characters')
     updates.push('password_hash=?');params.push(await bcrypt.hash(password,12))
    }
    if(updates.length){
     params.push(userId)
     await ctx.client.query(`UPDATE users SET ${updates.join(', ')} WHERE id=?`,params)
    }
   }
   await ctx.client.query('UPDATE management_access SET session_version=session_version+1 WHERE user_id=?',[userId])
   await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[userId])
   await audit(ctx,resource==='revoke'?'SESSIONS_REVOKED':resource==='update-user'?'USER_UPDATED':'PASSWORD_RESET',userId);return {userId}
  }
  if(resource==='policy'){
   const role=text(body.role),from=validDate(body.from),to=body.to?validDate(body.to):null
   const userId=body.userId?id(body.userId):null
   if(userId&&(await employee(ctx,userId)).role_code!==role)throw new ManagementError('Employee role must match the policy role')
   if(!managementRoles.includes(role as typeof managementRoles[number])||role==='director'||to&&to<from)throw new ManagementError('Invalid policy role or dates')
   const policy=validatePolicy(body.policy,role)
   // Lock the role row to serialize policy inserts, including initially empty ranges.
   await ctx.client.query('SELECT user_id FROM management_access WHERE role_code=? FOR UPDATE',[role])
   const overlaps=await ctx.client.query("SELECT id FROM management_policies WHERE role_code=? AND user_id<=>? AND effective_from<=COALESCE(?,'9999-12-31') AND (effective_to IS NULL OR effective_to>=?)",[role,userId,to,from])
   if(overlaps.rows.length)throw new ManagementError('Policy dates overlap an existing version; select a new effective period')
   const policyId=randomUUID();await ctx.client.query('INSERT INTO management_policies (id,role_code,user_id,effective_from,effective_to,policy,created_by) VALUES (?,?,?,?,?,?,?)',[policyId,role,userId,from,to,JSON.stringify(policy),ctx.userId])
   await audit(ctx,'POLICY_CREATED',policyId,{role,from,to,policy});return {id:policyId}
  }
  if(resource==='close-policy'){
   const policyId=id(body.id),to=validDate(body.to)
   const row=(await ctx.client.query<Row>('SELECT * FROM management_policies WHERE id=? FOR UPDATE',[policyId])).rows[0]
   if(!row||to<dateOnly(row.effective_from))throw new ManagementError('Invalid policy end date')
   const overlap=await ctx.client.query("SELECT id FROM management_policies WHERE role_code=? AND user_id<=>? AND id<>? AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?)",[row.role_code,row.user_id,policyId,to,dateOnly(row.effective_from)])
   if(overlap.rows.length)throw new ManagementError('End date overlaps another salary policy')
   await ctx.client.query('UPDATE management_policies SET effective_to=? WHERE id=?',[to,policyId])
   await audit(ctx,'POLICY_CLOSED',policyId,{previous:row,to});return {id:policyId}
  }
  if(resource==='sales-credit-mode'){
   const mode=text(body.mode)
   if(!['manual','agent-link','cashier'].includes(mode))throw new ManagementError('Invalid sales credit mode')
   await ctx.client.query("INSERT INTO management_settings (id,value) VALUES ('sales-credit',?) ON DUPLICATE KEY UPDATE value=VALUES(value)",[JSON.stringify({mode})])
   await audit(ctx,'SALES_CREDIT_MODE_CHANGED',null,{mode});return {mode}
  }
  throw new ManagementError('Unknown management action',404)
 })
}
async function registerCustomer(ctx:ManagementContext,body:Row){
 if(ctx.scopeType!=='branch'||!ctx.scopeId)throw new ManagementError('Assigned branch required',403)
 const name=text(body.name),phone=text(body.phone,32).replace(/[\s()-]/g,'').replace(/^00/,'+')
 const digits=phone.replace(/^\+/,'')
 const normalized=digits.startsWith('0')&&digits.length===10?'94'+digits.slice(1):digits.length===9&&digits.startsWith('7')?'94'+digits:digits
 if(!/^\d{9,15}$/.test(normalized))throw new ManagementError('Valid mobile number required')
 return transaction(ctx.client,async()=>{
  // The management normalized-phone unique key serializes concurrent allowance claims.
  const existing=await ctx.client.query<Row>("SELECT id FROM customers WHERE REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'+',''),'(',''),')','') IN (?,?,?) LIMIT 1",[normalized,'0'+normalized.slice(2),normalized.slice(2)])
  if(existing.rows.length)throw new ManagementError('Customer already exists; duplicate registration does not earn allowance')
  const customerId=randomUUID()
  await ctx.client.query('INSERT INTO customers (id,branch_id,name,phone) VALUES (?,?,?,?)',[customerId,ctx.scopeId,name,normalized])
  await ctx.client.query("INSERT INTO management_customer_activity (customer_id,user_id,branch_id,activity_date,normalized_phone) VALUES (?,?,?,DATE(CONVERT_TZ(NOW(),'+00:00','+05:30')),?)",[customerId,ctx.userId,ctx.scopeId,normalized])
  await audit(ctx,'CUSTOMER_REGISTERED',customerId,{branch:ctx.scopeId});return {customerId,status:'pending'}
 })
}

async function hasColumn(ctx:ManagementContext,table:string,column:string){
 const {rows}=await ctx.client.query<Row>(`SHOW COLUMNS FROM \`${table}\` LIKE ?`,[column])
 return rows.length>0
}

async function assertCustomerInScope(ctx:ManagementContext,customerId:string,forUpdate=false){
 const hasBranchCol=await hasColumn(ctx,'customers','branch_id')
 const cols=hasBranchCol?'id,name,phone,is_active,branch_id':'id,name,phone,is_active'
 const cust=(await ctx.client.query<Row>(`SELECT ${cols} FROM customers WHERE id=?${forUpdate?' FOR UPDATE':''}`,[customerId])).rows[0]
 if(!cust)throw new ManagementError('Customer not found',404)
 if(ctx.scopeType!=='company'){
  const allowed=await allowedBranches(ctx)
  if(hasBranchCol){
   if(!cust.branch_id||!allowed.includes(String(cust.branch_id)))throw new ManagementError('Customer outside assigned scope',403)
  }else{
   const inList=allowed.length?allowed.map(()=>'?').join(','):'NULL'
   const match=(await ctx.client.query<Row>(`SELECT 1 FROM invoices WHERE customer_id=? AND branch_id IN (${inList}) LIMIT 1`,[customerId,...allowed])).rows[0]
    ||(await ctx.client.query<Row>(`SELECT 1 FROM management_customer_activity WHERE customer_id=? AND branch_id IN (${inList}) LIMIT 1`,[customerId,...allowed])).rows[0]
   if(!match)throw new ManagementError('Customer outside assigned scope',403)
  }
 }
 return cust
}

async function assertUserInScope(ctx:ManagementContext,userId:string,forUpdate=false){
 const target=(await ctx.client.query<Row>(
  `SELECT u.id,u.name,u.email,u.branch_id,u.is_active,u.role_id,r.permissions,a.role_code,a.platform,a.status,a.scope_type,a.scope_id
   FROM users u JOIN roles r ON r.id=u.role_id LEFT JOIN management_access a ON a.user_id=u.id
   WHERE u.id=?${forUpdate?' FOR UPDATE':''}`,
  [userId]
 )).rows[0]
 if(!target)throw new ManagementError('User not found',404)
 if(jsonValue<Record<string,boolean>>(target.permissions).all)throw new ManagementError('Cannot modify Company Admin account',403)
 if(ctx.scopeType!=='company'){
  const allowed=await allowedBranches(ctx)
  if(target.role_code){
   if(target.scope_type==='company')throw new ManagementError('Employee outside assigned scope',403)
   if(target.scope_type==='branch'&&(!target.scope_id||!allowed.includes(String(target.scope_id))))throw new ManagementError('Employee outside assigned scope',403)
   if(target.scope_type==='region'){
    const rb=(await ctx.client.query<Row>('SELECT branch_id FROM management_branch_regions WHERE region_id=?',[target.scope_id])).rows
    if(!rb.length||rb.some(r=>!allowed.includes(String(r.branch_id))))throw new ManagementError('Employee outside assigned scope',403)
   }
   if(target.scope_type==='zone'){
    const zb=(await ctx.client.query<Row>('SELECT br.branch_id FROM management_branch_regions br JOIN regions r ON r.id=br.region_id WHERE r.zone_id=?',[target.scope_id])).rows
    if(!zb.length||zb.some(r=>!allowed.includes(String(r.branch_id))))throw new ManagementError('Employee outside assigned scope',403)
   }
  }else if(!target.branch_id||!allowed.includes(String(target.branch_id))){
   throw new ManagementError('Staff member outside assigned scope',403)
  }
 }
 return target
}

export async function toggleCustomerStatus(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const customerId=id(body.customerId)
 const explicit=typeof body.isActive==='boolean'?body.isActive:undefined
 const reason=optText(body.reason,500)
 return transaction(ctx.client,async()=>{
  const cust=await assertCustomerInScope(ctx,customerId,true)
  const nextActive=explicit!==undefined?explicit:!Number(cust.is_active)
  const nextAppStatus=nextActive?'active':'disabled'
  await ctx.client.query('UPDATE customers SET is_active=? WHERE id=?',[nextActive?1:0,customerId])
  const appUsers=(await ctx.client.query<Row>('SELECT id FROM app_users WHERE customer_id=? AND deleted_at IS NULL FOR UPDATE',[customerId])).rows
  if(appUsers.length){
   const appUserIds=appUsers.map(u=>String(u.id))
   const placeholders=appUserIds.map(()=>'?').join(',')
   await ctx.client.query(`UPDATE app_users SET status=? WHERE id IN (${placeholders})`,[nextAppStatus,...appUserIds])
   if(!nextActive){
    await ctx.client.query(`UPDATE app_refresh_tokens SET revoked_at=NOW() WHERE user_id IN (${placeholders}) AND revoked_at IS NULL`,appUserIds)
    await ctx.client.query(`DELETE FROM app_devices WHERE user_id IN (${placeholders})`,appUserIds)
   }
  }
  await audit(ctx,nextActive?'CUSTOMER_ACTIVATED':'CUSTOMER_DEACTIVATED',customerId,{isActive:nextActive,appStatus:appUsers.length?nextAppStatus:null,reason})
  return {customerId,isActive:nextActive,appStatus:appUsers.length?nextAppStatus:null}
 })
}

export async function toggleStaffStatus(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const userId=id(body.userId)
 const explicit=typeof body.isActive==='boolean'?body.isActive:undefined
 const reason=optText(body.reason,500)
 return transaction(ctx.client,async()=>{
  const target=await assertUserInScope(ctx,userId,true)
  const nextActive=explicit!==undefined?explicit:!Number(target.is_active)
  if(!nextActive&&userId===ctx.userId)throw new ManagementError('Cannot deactivate your own account',400)
  await ctx.client.query('UPDATE users SET is_active=? WHERE id=?',[nextActive?1:0,userId])
  const accessStatus=target.role_code?(nextActive?'active':'inactive'):null
  if(target.role_code){
   if(!nextActive){
    await ctx.client.query("UPDATE management_access SET status='inactive',session_version=session_version+1 WHERE user_id=?",[userId])
    await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[userId])
   }else{
    await ctx.client.query("UPDATE management_access SET status='active' WHERE user_id=?",[userId])
   }
  }
  await audit(ctx,nextActive?'STAFF_ACTIVATED':'STAFF_DEACTIVATED',userId,{isActive:nextActive,accessStatus,reason})
  return {userId,isActive:nextActive,accessStatus}
 })
}

export async function createCustomerCredentials(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const customerId=id(body.customerId)
 const downloadLink=optText(body.downloadLink,300)
 const comp=await pool.query<{name:string}>('SELECT name FROM companies WHERE id=? LIMIT 1',[ctx.companyId])
 const companyName=comp.rows[0]?.name?String(comp.rows[0].name):'POS ERP'
 return transaction(ctx.client,async()=>{
  await assertCustomerInScope(ctx,customerId,true)
  const inviteRes=await inviteAppUsers({
   tp:ctx.client,
   companyName,
   targets:[{customer_id:customerId}],
   downloadLink,
   sentBy:ctx.name||ctx.userId,
  })
  const item=inviteRes.results[0]
  if(!item||!item.ok){
   if(item?.skipped_reason==='NOT_FOUND')throw new ManagementError('Customer not found',404)
   if(item?.skipped_reason==='NO_VALID_PHONE')throw new ManagementError('Customer does not have a valid mobile number',400)
   throw new ManagementError('Failed to create customer credentials',400)
  }
  await audit(ctx,'CUSTOMER_CREDENTIALS_CREATED',customerId,{appUserId:item.user_id,phone:item.phone,loginIds:item.login_ids,roles:item.roles,dispatchId:item.dispatch_id})
  return {
   customerId,
   userId:item.user_id!,
   name:item.name!,
   phone:item.phone!,
   loginIds:item.login_ids||[],
   roles:item.roles||[],
   message:item.message!,
   whatsappUrl:item.whatsapp_url!,
   dispatchId:item.dispatch_id!,
   channel:inviteRes.channel,
  }
 })
}

export async function resetAppUserPassword(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const appUserId=body.appUserId?id(body.appUserId):null
 const customerId=body.customerId?id(body.customerId):null
 if(!appUserId&&!customerId)throw new ManagementError('appUserId or customerId is required')
 const downloadLink=optText(body.downloadLink,300)
 const comp=await pool.query<{name:string}>('SELECT name FROM companies WHERE id=? LIMIT 1',[ctx.companyId])
 const companyName=comp.rows[0]?.name?String(comp.rows[0].name):'POS ERP'
 return transaction(ctx.client,async()=>{
  const appUser=(await ctx.client.query<Row>(
   appUserId
    ?'SELECT * FROM app_users WHERE id=? AND deleted_at IS NULL FOR UPDATE'
    :'SELECT * FROM app_users WHERE customer_id=? AND deleted_at IS NULL LIMIT 1 FOR UPDATE',
   [appUserId||customerId]
  )).rows[0]
  if(!appUser)throw new ManagementError('App user not found',404)
  if(ctx.scopeType!=='company'){
   if(appUser.customer_id){
    await assertCustomerInScope(ctx,String(appUser.customer_id))
   }else if(appUser.agent_id){
    const allowed=await allowedBranches(ctx)
    const ag=(await ctx.client.query<Row>('SELECT branch_id FROM agents WHERE id=?',[appUser.agent_id])).rows[0]
    if(!ag?.branch_id||!allowed.includes(String(ag.branch_id)))throw new ManagementError('App user outside assigned scope',403)
   }else{
    throw new ManagementError('App user outside assigned scope',403)
   }
  }
  const resolvedAppUserId=String(appUser.id)
  const temp=generateTempPassword()
  const hash=await hashPassword(temp)
  await ctx.client.query(
   `UPDATE app_users SET password_hash=?, must_change_password=1, temp_password_expires_at=DATE_ADD(NOW(),INTERVAL ${TEMP_PASSWORD_DAYS} DAY), failed_logins=0, locked_until=NULL WHERE id=?`,
   [hash,resolvedAppUserId]
  )
  await ctx.client.query(
   "UPDATE app_password_reset_requests SET status='resolved', resolved_at=NOW(), resolved_by=? WHERE user_id=? AND status='pending'",
   [ctx.name||ctx.userId,resolvedAppUserId]
  )
  await ctx.client.query('UPDATE app_refresh_tokens SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[resolvedAppUserId])
  const phone=appUser.phone?normalizePhone(String(appUser.phone)):null
  const loginIds=[...(phone?[phone]:[]),...(appUser.member_no?[String(appUser.member_no)]:[])]
  const message=`Hello ${appUser.name}, your ${companyName} app password has been reset.\n`
   +(downloadLink?`Download: ${downloadLink}\n`:'')
   +(loginIds.length?`Login: ${loginIds.join(' or ')}\n`:'')
   +`Temporary password: ${temp}\n`
   +`You will be asked to set a new password at next login (valid ${TEMP_PASSWORD_DAYS} days).`
  let whatsappUrl:string|null=null
  let dispatchId:string|null=null
  if(phone){
   whatsappUrl=`https://wa.me/${toWhatsAppNumber(phone)}?text=${encodeURIComponent(message)}`
   dispatchId=randomUUID()
   await ctx.client.query(
    "INSERT INTO app_credential_dispatches (id,user_id,channel,status,sent_by) VALUES (?,?,'whatsapp_click','prepared',?)",
    [dispatchId,resolvedAppUserId,ctx.name||ctx.userId]
   )
  }
  await audit(ctx,'APP_USER_PASSWORD_RESET',resolvedAppUserId,{customerId:appUser.customer_id||null,phone:phone||null,dispatchId})
  return {
   appUserId:resolvedAppUserId,
   customerId:appUser.customer_id?String(appUser.customer_id):null,
   name:String(appUser.name),
   phone,
   tempPassword:temp,
   message,
   whatsappUrl,
   dispatchId,
  }
 })
}

export async function resetStaffCredentials(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const userId=id(body.userId)
 const hasPassword=body.password!==undefined&&body.password!==null&&body.password!==''
 const hasPin=body.pin!==undefined&&body.pin!==null&&body.pin!==''
 if(!hasPassword&&!hasPin)throw new ManagementError('Provide a new password and/or PIN')
 let passwordHash:string|null=null
 let pinHash:string|null=null
 if(hasPassword){
  const password=text(body.password,256)
  if(password.length<12)throw new ManagementError('Password must have at least 12 characters')
  passwordHash=await bcrypt.hash(password,12)
 }
 if(hasPin){
  const pin=text(body.pin,16)
  if(!/^\d{4,8}$/.test(pin))throw new ManagementError('PIN must be 4 to 8 digits')
  pinHash=await bcrypt.hash(pin,12)
 }
 return transaction(ctx.client,async()=>{
  const target=await assertUserInScope(ctx,userId,true)
  const updates:string[]=[],params:unknown[]=[]
  if(passwordHash){updates.push('password_hash=?');params.push(passwordHash)}
  if(pinHash){updates.push('pin_hash=?');params.push(pinHash)}
  params.push(userId)
  await ctx.client.query(`UPDATE users SET ${updates.join(', ')} WHERE id=?`,params)
  if(target.role_code){
   await ctx.client.query('UPDATE management_access SET session_version=session_version+1 WHERE user_id=?',[userId])
   await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND revoked_at IS NULL',[userId])
  }
  await audit(ctx,'STAFF_CREDENTIALS_RESET',userId,{passwordReset:hasPassword,pinReset:hasPin})
  return {userId,passwordReset:hasPassword,pinReset:hasPin}
 })
}

export async function updateSelfAccount(ctx:ManagementContext,body:{currentPassword?:string;email?:string;newPassword?:string}){
 requireDirectorOrControl(ctx)
 const currentPassword=typeof body.currentPassword==='string'?body.currentPassword:''
 if(!currentPassword)throw new ManagementError('Current password is required',400)
 if(body.email!==undefined&&body.email!==null&&typeof body.email!=='string')throw new ManagementError('Use a valid email address',400)
 if(body.newPassword!==undefined&&body.newPassword!==null&&typeof body.newPassword!=='string')throw new ManagementError('Invalid new password',400)
 const nextEmail=typeof body.email==='string'?body.email.trim().toLowerCase():''
 const nextPassword=typeof body.newPassword==='string'?body.newPassword:''
 const emailUpdated=nextEmail.length>0
 const passwordUpdated=nextPassword.length>0
 if(!emailUpdated&&!passwordUpdated)throw new ManagementError('Provide a new email or password',400)
 if(emailUpdated&&(nextEmail.length>255||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)))throw new ManagementError('Use a valid email address',400)
 if(passwordUpdated&&(nextPassword.length<8||Buffer.byteLength(nextPassword,'utf8')>72))throw new ManagementError('New password must be between 8 characters and 72 bytes',400)
 return transaction(ctx.client,async()=>{
  const user=(await ctx.client.query<Row>('SELECT id,email,password_hash FROM users WHERE id=? FOR UPDATE',[ctx.userId])).rows[0]
  if(!user)throw new ManagementError('User not found',404)
  if(!(await bcrypt.compare(currentPassword,String(user.password_hash||''))))throw new ManagementError('Current password is incorrect',401)
  const updates:string[]=[],params:unknown[]=[]
  if(emailUpdated){
   const dup=(await ctx.client.query<Row>('SELECT id FROM users WHERE LOWER(email)=? AND id<>?',[nextEmail,ctx.userId])).rows[0]
   if(dup)throw new ManagementError('Email address is already in use by another account',409)
   updates.push('email=?');params.push(nextEmail)
  }
  if(passwordUpdated){
   const passwordHash=await bcrypt.hash(nextPassword,10)
   updates.push('password_hash=?');params.push(passwordHash)
  }
  params.push(ctx.userId)
  await ctx.client.query(`UPDATE users SET ${updates.join(', ')} WHERE id=?`,params)
  const updatedEmail=emailUpdated?nextEmail:String(user.email||'')
  await audit(ctx,'SELF_ACCOUNT_UPDATED',ctx.userId,{emailUpdated,passwordUpdated,...(emailUpdated?{email:nextEmail}:{})})
  return {userId:ctx.userId,email:updatedEmail,emailUpdated,passwordUpdated}
 })
}

export async function saveTarget(ctx:ManagementContext,body:Row){
 requireDirectorOrControl(ctx)
 const userId=id(body.userId)
 const dates=period(body.from,body.to),activeFrom=validDate(body.activeFrom),activeTo=body.activeTo?validDate(body.activeTo):null,status=text(body.status)
 if(!['active','inactive'].includes(status)||activeFrom<dates.start||activeFrom>dates.end||activeTo&&(activeTo<activeFrom||activeTo>dates.end))throw new ManagementError('Invalid target activation dates/status')
 const targetAmount=amount(body.amount)
 return transaction(ctx.client,async()=>{
  await assertUserInScope(ctx,userId,true)
  const old=await ctx.client.query<Row>('SELECT * FROM management_targets WHERE user_id=? AND period_start=? FOR UPDATE',[userId,dates.start])
  const targetId=old.rows[0]?.id||randomUUID()
  await ctx.client.query(`INSERT INTO management_targets (id,user_id,period_start,period_end,amount,active_from,active_to,status) VALUES (?,?,?,?,?,?,?,?)
   ON DUPLICATE KEY UPDATE amount=VALUES(amount),active_from=VALUES(active_from),active_to=VALUES(active_to),status=VALUES(status),revision=revision+1`,[targetId,userId,dates.start,dates.end,targetAmount,activeFrom,activeTo,status])
  await audit(ctx,'TARGET_UPDATED',String(targetId),{previous:old.rows[0]||null,next:{userId,from:dates.start,to:dates.end,amount:targetAmount,activeFrom,activeTo,status}})
  return {id:targetId}
 })
}

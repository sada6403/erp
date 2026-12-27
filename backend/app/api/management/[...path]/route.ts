import { NextRequest,NextResponse } from 'next/server'
import { authorize,login,ManagementError,sessionCookie,requireBrowserOrigin,type ManagementContext,type ManagementPlatform } from '@/lib/management/access'
import { readManagement,resetAppUserPassword,resetStaffCredentials,updateSelfAccount,writeManagement } from '@/lib/management/service'
import { getAlertsMonitor,getAppActivityMonitor,getAppOverview,getCustomerDetail,getCustomersMonitor,getCustomerStatement,getSmartBuyMonitor,parseMonitoringFilters } from '@/lib/management/monitoring'
import { exportManagementReport } from '@/lib/management/export'
import { authLimiter } from '@/lib/rateLimit'

export const dynamic='force-dynamic'
const SENSITIVE_POST_RESOURCES=new Set(['self-account','customer-credentials','app-user-reset-password','reset-app-password','staff-reset-credentials','reset-staff-credentials','reset-password'])
function response(data:unknown,status=200){return NextResponse.json(data,{status,headers:{'Cache-Control':'no-store','Pragma':'no-cache'}})}
async function handle(req:NextRequest,params:Promise<{path:string[]}>) {
 let ctx:ManagementContext|undefined
 try{
  const resource=(await params).path.join('/')
  if(resource==='login'&&req.method==='POST'){
   const limited=authLimiter(req);if(limited)return limited
   const body=await req.json()
   const platform=String(body.platform) as ManagementPlatform
   // Browsers use cookie transport; native control/mobile clients explicitly request bearer transport.
   const bearer=body.transport==='bearer'
   if(!bearer)requireBrowserOrigin(req)
   const result=await login(String(body.company||''),String(body.email||''),String(body.password||''),platform)
   const res=response(bearer?{success:true,data:result}:{success:true,data:{userId:result.userId}})
   if(!bearer)res.cookies.set(sessionCookie,result.token,{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/management',maxAge:8*3600})
   return res
  }
  ctx=await authorize(req)
  if(resource==='logout'&&req.method==='POST'){
   await ctx.client.query('UPDATE management_sessions SET revoked_at=NOW() WHERE user_id=? AND platform=? AND revoked_at IS NULL',[ctx.userId,ctx.platform])
   const res=response({success:true});res.cookies.set(sessionCookie,'',{httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/api/management',maxAge:0});return res
  }
  if(req.method==='GET'){
   const q=req.nextUrl.searchParams
   if(resource==='app-overview')return response({success:true,data:await getAppOverview(ctx.companyId,parseMonitoringFilters(q),ctx)})
   if(resource==='smartbuy')return response({success:true,data:await getSmartBuyMonitor(ctx.companyId,parseMonitoringFilters(q),ctx)})
   if(resource==='customers'){
    const customerId=q.get('customerId')?.trim()
    if(customerId&&q.get('statement')==='1')return response({success:true,data:await getCustomerStatement(ctx.companyId,customerId,parseMonitoringFilters(q),ctx)})
    return response({success:true,data:customerId?await getCustomerDetail(ctx.companyId,customerId,ctx):await getCustomersMonitor(ctx.companyId,parseMonitoringFilters(q),ctx)})
   }
   if(resource==='export'){
    const report=q.get('report')?.trim()||''
    const format=q.get('format')?.trim()||'xlsx'
    const {buffer,filename,contentType}=await exportManagementReport(ctx,report,format,q)
    return new NextResponse(new Uint8Array(buffer),{status:200,headers:{'Content-Type':contentType,'Content-Disposition':`attachment; filename="${filename}"`,'Cache-Control':'no-store','Pragma':'no-cache'}})
   }
   if(resource==='app-monitor')return response({success:true,data:await getAppActivityMonitor(ctx.companyId,parseMonitoringFilters(q),ctx)})
   if(resource==='alerts')return response({success:true,data:await getAlertsMonitor(ctx.companyId,parseMonitoringFilters(q),ctx)})
   return response({success:true,data:await readManagement(ctx,resource,q)})
  }
  if(req.method==='POST'){
   if(SENSITIVE_POST_RESOURCES.has(resource)){const limited=authLimiter(req);if(limited)return limited}
   const body=await req.json()
   if(resource==='reset-app-password')return response({success:true,data:await resetAppUserPassword(ctx,body)})
   if(resource==='reset-staff-credentials')return response({success:true,data:await resetStaffCredentials(ctx,body)})
   if(resource==='self-account')return response({success:true,data:await updateSelfAccount(ctx,body)})
   return response({success:true,data:await writeManagement(ctx,resource,body)})
  }
  return response({success:false,error:'Method not allowed'},405)
 }catch(error){
  console.error('[management error]', error)
  if(error instanceof ManagementError)return response({success:false,error:error.status<500?error.message:'Service temporarily unavailable'},error.status)
  if(error instanceof SyntaxError)return response({success:false,error:'Invalid JSON'},400)
  const code=(error as {code?:string}).code
  if(code==='ER_NO_SUCH_TABLE')return response({success:false,error:'Management setup required. Apply the backup-first management migration in the test environment.'},503)
  if(code==='ER_DUP_ENTRY')return response({success:false,error:'This record already exists. Refresh before retrying.'},409)
  // Validation errors from the pure policy engine are safe; database/connection errors are not.
  if(error instanceof Error && !code && /^(Invalid |Commission |General managers |Below-minimum |Customer targets |Salary policy |Deductions )/.test(error.message))return response({success:false,error:error.message},400)
  return response({success:false,error:'Service temporarily unavailable'},503)
 }finally{ctx?.client.release()}
}
export async function GET(req:NextRequest,{params}:{params:Promise<{path:string[]}>}){return handle(req,params)}
export async function POST(req:NextRequest,{params}:{params:Promise<{path:string[]}>}){return handle(req,params)}

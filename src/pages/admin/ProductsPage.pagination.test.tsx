import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ProductsPage from './ProductsPage'
import { useProductsStore } from '@/store/productsStore'

vi.mock('react-hot-toast',()=>({default:{error:vi.fn(),success:vi.fn()}}))
vi.mock('@/store/authStore',()=>{
  const user={id:'admin',branch_id:'main',role:{permissions:{all:true}}}
  return {useAuthStore:Object.assign(()=>({user}),{getState:()=>({user})})}
})
let list: ReturnType<typeof vi.fn>
beforeEach(()=>{
  useProductsStore.setState({products:[],categories:[],suppliers:[],loaded:false,loading:false})
  list=vi.fn(async(filters:any)=>({success:true,total:205,brands:['Brand'],data:[{id:'p'+filters.offset,name:'Product '+filters.offset,sku:'SKU'+filters.offset,unit:'pcs',selling_price:100,cost_price:70,stock:10,is_active:1}]}))
  Object.defineProperty(window,'api',{configurable:true,value:{products:{list,catalogAudit:vi.fn().mockResolvedValue({success:true,data:{totalProducts:205,missingSku:0,duplicateSkuGroups:0,totalCategories:0,missingShortCodes:0,nonNormalizedCategories:0}})},admin:{categories:{list:vi.fn().mockResolvedValue({success:true,data:[]})},suppliers:{list:vi.fn().mockResolvedValue({success:true,data:[]})},branches:{list:vi.fn().mockResolvedValue({success:true,data:[]})}},on:()=>()=>{}}})
})
afterEach(()=>cleanup())
it('AUD-019/020 requests bounded pages once and never reloads the whole catalogue for masters',async()=>{
  render(<ProductsPage/>)
  await screen.findByText('Product 0')
  expect(list).toHaveBeenCalledTimes(1)
  expect(list.mock.calls[0][0]).toMatchObject({limit:100,offset:0})
  fireEvent.click(screen.getByRole('button',{name:'Next'}))
  await screen.findByText('Product 100')
  expect(list.mock.calls.at(-1)?.[0]).toMatchObject({limit:100,offset:100})
  fireEvent.change(screen.getByPlaceholderText('Enter Keyword...'),{target:{value:'Milk'}})
  await waitFor(()=>expect(list.mock.calls.at(-1)?.[0]).toMatchObject({search:'Milk',limit:100,offset:0}))
  expect(list.mock.calls.every(([filters])=>filters.limit===100)).toBe(true)
})

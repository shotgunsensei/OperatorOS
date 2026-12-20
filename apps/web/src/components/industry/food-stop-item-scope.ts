import type {FoodStopItemTrace} from '@/lib/auth';

const states=new Set<FoodStopItemTrace['state']>(['receipt_limit','uncertain','refunds_unallocated','reviewed','stop_unreviewed']);

export function matchesFoodStopItemScope(response:unknown,stop:string){
  return !!response&&typeof response==='object'&&'stopId' in response&&response.stopId===stop&&
    'state' in response&&states.has(response.state as FoodStopItemTrace['state']);
}

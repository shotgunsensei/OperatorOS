type RecordIdentity={id:string;kind:string};

export function assertUniqueConsignmentStockPage<T extends RecordIdentity>(
  loaded:ReadonlyMap<string,T>,page:readonly T[],
) {
  const inPage=new Map<string,T>();
  for(const row of page){
    const previous=inPage.get(row.id)??loaded.get(row.id);
    if(previous&&(['stock_item','owned_stock_item','owned_intake','owned_stock_movement','location_cycle_count','location_count_review'].includes(previous.kind)||['stock_item','owned_stock_item','owned_intake','owned_stock_movement','location_cycle_count','location_count_review'].includes(row.kind))){
      throw new Error('Stock records changed while loading. Refresh before using this workspace.');
    }
    inPage.set(row.id,row);
  }
}

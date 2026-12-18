import {AsyncLocalStorage} from 'node:async_hooks';

export const modelMeter=new AsyncLocalStorage();

export function meteredModel(operation,options) {
  const meter=modelMeter.getStore();
  return meter?.call ? meter.call(operation,options) : operation(()=>{});
}

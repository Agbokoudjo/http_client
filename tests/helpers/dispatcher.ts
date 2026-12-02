import { NodeEventDispatcher } from '@wlindabla/event_dispatcher/node';

/** Test factory replacing the removed createEventDispatcher() */
export const createEventDispatcher = () => new NodeEventDispatcher();

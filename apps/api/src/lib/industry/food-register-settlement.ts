import { randomUUID } from 'node:crypto';
import { applyCash } from './food-register-money.js';

export type SettlementScope = {
  tenantId: string;
  drawerId: string;
  actorId: string;
};

export type CashCommand = {
  orderId: string;
  operationId: string;
  expectedVersion: number;
  receivedCents: number;
};

export type LockedCashOrder = {
  version: number;
  remainingCents: number;
  drawerOpen: boolean;
  voided?: boolean;
  discounted?: boolean;
  discountSplitAllowed?: boolean;
};

export type RegisterCashResult = ReturnType<typeof applyCash> & {
  version: number;
  receiptId: string | null;
};

export type CashPosting = {
  expectedVersion: number;
  result: RegisterCashResult;
};

/**
 * Adapter must execute all operations on one PostgreSQL transaction. Lock the
 * drawer and order in a consistent order, verify current actor assignment
 * under the trusted tenant, and return null for every scope mismatch.
 * Commit the tender, updated order, audit and (only on final payment)
 * immutable receipt together. Enforce uniqueness in storage.
 */
export interface SettlementTransaction {
  lockAuthorizedOrder(scope: SettlementScope, orderId: string): Promise<LockedCashOrder | null>;
  findPosting(scope: SettlementScope, orderId: string, operationId: string): Promise<CashPosting | null>;
  commitPosting(scope: SettlementScope, command: CashCommand, result: RegisterCashResult): Promise<void>;
}

type Failure = 'REGISTER_ORDER_NOT_FOUND' | 'CASH_REPLAY_CONFLICT' | 'REGISTER_DRAWER_CLOSED' |
  'REGISTER_ORDER_VOIDED' | 'REGISTER_VERSION_CONFLICT' | 'REGISTER_ORDER_SETTLED' | 'REGISTER_INVALID_CASH_COMMAND' | 'REGISTER_DISCOUNT_REQUIRES_FULL_TENDER';

export class RegisterSettlementError extends Error {
  constructor(readonly code: Failure) { super(code); }
}

export async function postRegisterCash(
  tx: SettlementTransaction,
  scope: SettlementScope,
  command: CashCommand,
): Promise<RegisterCashResult> {
  const order = await tx.lockAuthorizedOrder(scope, command.orderId);
  if (!order) throw new RegisterSettlementError('REGISTER_ORDER_NOT_FOUND');
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(command.operationId) ||
    !Number.isSafeInteger(command.expectedVersion) || command.expectedVersion < 1 ||
    !Number.isSafeInteger(command.receivedCents) || command.receivedCents < 1 ||
    command.receivedCents > 999_999_999) {
    throw new RegisterSettlementError('REGISTER_INVALID_CASH_COMMAND');
  }

  // Recheck authorization above even when an exact matching operation exists.
  // Conversely, an authorized replay may legitimately refer to an old version
  // or a drawer since closed, so check replay before mutable state.
  const posting = await tx.findPosting(scope, command.orderId, command.operationId);
  if (posting) {
    if (posting.expectedVersion !== command.expectedVersion ||
      posting.result.receivedCents !== command.receivedCents) {
      throw new RegisterSettlementError('CASH_REPLAY_CONFLICT');
    }
    return posting.result;
  }
  if (order.voided) throw new RegisterSettlementError('REGISTER_ORDER_VOIDED');
  if (!order.drawerOpen) throw new RegisterSettlementError('REGISTER_DRAWER_CLOSED');
  if (order.version !== command.expectedVersion) throw new RegisterSettlementError('REGISTER_VERSION_CONFLICT');
  if (order.remainingCents === 0) throw new RegisterSettlementError('REGISTER_ORDER_SETTLED');

  if(order.discounted&&!order.discountSplitAllowed&&command.receivedCents<order.remainingCents)throw new RegisterSettlementError('REGISTER_DISCOUNT_REQUIRES_FULL_TENDER');
  const tender = applyCash(order.remainingCents, command.receivedCents);
  const result: RegisterCashResult = {
    ...tender,
    version: order.version + 1,
    receiptId: tender.remainingCents === 0 ? randomUUID() : null,
  };
  await tx.commitPosting(scope, command, result);
  return result;
}

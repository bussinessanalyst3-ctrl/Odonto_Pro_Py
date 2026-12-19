import { pgTable, uuid, varchar, text, timestamp, bigint, integer, date, primaryKey, boolean } from 'drizzle-orm/pg-core';
import { organizations, branches } from './organizations.ts';
import { patients } from './patients.ts';
import { users } from './users.ts';
import { services } from './services.ts';
import { appointments } from './appointments.ts';

export const quotes = pgTable('quotes', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  planId: uuid('plan_id'),
  planName: varchar('plan_name', { length: 200 }),
  odontologistId: uuid('odontologist_id').references(() => users.id),
  quoteNumber: varchar('quote_number', { length: 50 }).notNull(),
  totalAmount: bigint('total_amount', { mode: 'number' }).notNull(), // En PYG (Guaraníes)
  discountAmount: bigint('discount_amount', { mode: 'number' }).default(0).notNull(),
  finalAmount: bigint('final_amount', { mode: 'number' }).notNull(),
  status: varchar('status', { length: 20 }).default('PENDIENTE').notNull(), // PENDIENTE, APROBADO, RECHAZADO, VENCIDO
  validUntil: date('valid_until'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const quoteItems = pgTable('quote_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  quoteId: uuid('quote_id').notNull().references(() => quotes.id),
  serviceId: uuid('service_id').references(() => services.id),
  toothNumber: integer('tooth_number'),
  description: text('description').notNull(),
  quantity: integer('quantity').default(1).notNull(),
  unitPrice: bigint('unit_price', { mode: 'number' }).notNull(),
  subtotal: bigint('subtotal', { mode: 'number' }).notNull(),
  appliedModality: varchar('applied_modality', { length: 30 }), // PARTICULAR, PLAN_SEGURO
  appliedPlanId: uuid('applied_plan_id'),
  appliedPlanName: varchar('applied_plan_name', { length: 200 }),
  originalListPrice: bigint('original_list_price', { mode: 'number' }),
});

export const treatments = pgTable('treatments', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  quoteId: uuid('quote_id').references(() => quotes.id),
  serviceId: uuid('service_id').references(() => services.id),
  treatmentCode: varchar('treatment_code', { length: 30 }), // Ej: TRA-0001
  title: varchar('title', { length: 200 }).notNull(),
  totalAmount: bigint('total_amount', { mode: 'number' }).notNull(),
  paidAmount: bigint('paid_amount', { mode: 'number' }).default(0).notNull(),
  balanceDue: bigint('balance_due', { mode: 'number' }).notNull(),
  status: varchar('status', { length: 25 }).default('EN_PROGRESO').notNull(), // PLANIFICADO, EN_PROGRESO, COMPLETADO, SUSPENDIDO
  appliedModality: varchar('applied_modality', { length: 30 }).default('PARTICULAR'),
  appliedPlanId: uuid('applied_plan_id'),
  appliedPlanName: varchar('applied_plan_name', { length: 200 }),
  originalListPrice: bigint('original_list_price', { mode: 'number' }),
  treatmentPlanType: varchar('treatment_plan_type', { length: 20 }).default('ESTANDAR').notNull(),
  totalSessions: integer('total_sessions'),
  completedSessions: integer('completed_sessions').default(0).notNull(),
  downPaymentAmount: bigint('down_payment_amount', { mode: 'number' }),
  installmentAmount: bigint('installment_amount', { mode: 'number' }),
  nextControlDate: date('next_control_date'),
  startDate: date('start_date'),
  completedDate: date('completed_date'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const cashRegisters = pgTable('cash_registers', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  openedBy: uuid('opened_by').notNull().references(() => users.id),
  closedBy: uuid('closed_by').references(() => users.id),
  openingAmount: bigint('opening_amount', { mode: 'number' }).notNull(), // Apertura en PYG
  closingAmountExpected: bigint('closing_amount_expected', { mode: 'number' }),
  closingAmountReal: bigint('closing_amount_real', { mode: 'number' }),
  differenceAmount: bigint('difference_amount', { mode: 'number' }),
  status: varchar('status', { length: 20 }).default('ABIERTA').notNull(), // ABIERTA, CERRADA, ARQUEADA
  closureType: varchar('closure_type', { length: 30 }).default('MANUAL').notNull(), // MANUAL, AUTOMATICO_SIN_ARQUEO
  withdrawalAmount: bigint('withdrawal_amount', { mode: 'number' }).default(0).notNull(),
  carryoverAmount: bigint('carryover_amount', { mode: 'number' }),
  carryoverSourceRegisterId: uuid('carryover_source_register_id'),
  openingAdjusted: boolean('opening_adjusted').default(false).notNull(),
  openingAdjustmentReason: text('opening_adjustment_reason'),
  autoClosedAt: timestamp('auto_closed_at', { withTimezone: true }),
  autoClosedResponsibleUserId: uuid('auto_closed_responsible_user_id').references(() => users.id),
  skipAutoClose: boolean('skip_auto_close').default(false).notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  observations: text('observations'),
});

export const cashMovements = pgTable('cash_movements', {
  id: uuid('id').defaultRandom().primaryKey(),
  cashRegisterId: uuid('cash_register_id').notNull().references(() => cashRegisters.id),
  movementType: varchar('movement_type', { length: 20 }).notNull(), // INGRESO, EGRESO, AJUSTE
  amount: bigint('amount', { mode: 'number' }).notNull(),
  paymentMethod: varchar('payment_method', { length: 30 }).notNull(), // EFECTIVO, TARJETA_DEBITO, TARJETA_CREDITO, TRANSFERENCIA_SIPAP, QR
  concept: varchar('concept', { length: 255 }).notNull(),
  referenceNumber: varchar('reference_number', { length: 100 }), // Nro Comprobante SIPAP o Voucher
  performedBy: uuid('performed_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const payments = pgTable('payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id),
  branchId: uuid('branch_id').notNull().references(() => branches.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  treatmentId: uuid('treatment_id').references(() => treatments.id),
  appointmentId: uuid('appointment_id').references(() => appointments.id),
  cashMovementId: uuid('cash_movement_id').references(() => cashMovements.id),
  receiptNumber: varchar('receipt_number', { length: 50 }).notNull(), // Ej: REC-0001-000001
  invoiceNumber: varchar('invoice_number', { length: 50 }), // Legacy histórico (no generado para pagos nuevos)
  externalInvoiceNumber: varchar('external_invoice_number', { length: 60 }), // Referencia opcional de factura externa
  amount: bigint('amount', { mode: 'number' }).notNull(),
  paymentMethod: varchar('payment_method', { length: 30 }).notNull(),
  status: varchar('status', { length: 20 }).default('COMPLETADO').notNull(),
  notes: text('notes'),
  observations: text('observations'),
  receivedBy: uuid('received_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const branchReceiptSequences = pgTable(
  'branch_receipt_sequences',
  {
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    branchId: uuid('branch_id').notNull().references(() => branches.id),
    branchPrefix: varchar('branch_prefix', { length: 16 }).notNull(),
    lastSequence: bigint('last_sequence', { mode: 'number' }).default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.organizationId, table.branchId] }),
  })
);

export const orgEntitySequences = pgTable(
  'org_entity_sequences',
  {
    organizationId: uuid('organization_id').notNull().references(() => organizations.id),
    entityType: varchar('entity_type', { length: 32 }).notNull(),
    prefix: varchar('prefix', { length: 16 }).notNull(),
    lastSequence: bigint('last_sequence', { mode: 'number' }).default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.organizationId, table.entityType] }),
  })
);

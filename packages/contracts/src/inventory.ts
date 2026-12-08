import { z } from 'zod';

export const inventoryMovementIdSchema = z.uuid().transform((id) => id.toLowerCase());
export const inventoryMovementKindSchema = z.enum(['receipt', 'withdrawal']);
export const inventoryStockStatusSchema = z.enum(['instock', 'outofstock', 'onbackorder']);

export const inventoryMovementRequestSchema = z
  .strictObject({
    movementId: inventoryMovementIdSchema,
    kind: inventoryMovementKindSchema,
    lines: z
      .array(
        z.strictObject({
          catalogItemId: z.string().min(1).max(500),
          quantity: z.number().int().min(1).max(100_000),
        }),
      )
      .min(1)
      .max(50),
    reason: z.string().trim().max(500).optional(),
  })
  .refine(({ lines }) => new Set(lines.map((line) => line.catalogItemId)).size === lines.length, {
    path: ['lines'],
    message: 'Each catalog item can appear only once',
  });

export const inventoryMovementResultSchema = z.object({
  movementId: inventoryMovementIdSchema,
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        stockOwnerId: z.number().int().positive(),
        quantityBefore: z.number().int(),
        quantityAfter: z.number().int(),
        stockStatus: inventoryStockStatusSchema,
        stockOwnerStatus: inventoryStockStatusSchema.optional(),
      }),
    )
    .min(1)
    .max(50),
});

export type InventoryMovementRequest = z.infer<typeof inventoryMovementRequestSchema>;
export type InventoryMovementKind = z.infer<typeof inventoryMovementKindSchema>;
export type InventoryMovementResult = z.infer<typeof inventoryMovementResultSchema>;
export type InventoryMovementLine = InventoryMovementRequest['lines'][number] & {
  productId: number;
  name: string;
  sku: string | null;
};

export type InventoryMovement = {
  movementId: string;
  kind: InventoryMovementKind;
  reason: string | null;
  status: 'pending' | 'applied' | 'rejected';
  actorId: string;
  actor: string | null;
  createdAt: string;
  updatedAt: string;
  lines: InventoryMovementLine[];
  items: InventoryMovementResult['items'];
  error: string | null;
  errorProductId: number | null;
};

import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QuickRestockModal } from './QuickRestockModal';
import { ToastProvider } from '../utils/toast';
import { Product } from '../types';

const sampleProduct: Product = {
  id: 'p1',
  name: 'Soap',
  sku: 'SOAP',
  barcode: '000001',
  price: 1000,
  cost: 500,
  min_stock_level: 5,
  category: 'General',
  use_stock: true,
  stock: 20,
  stocks: [
    { id: 's1', product_id: 'p1', branch_id: 'b1', quantity: 2 },
    { id: 's2', product_id: 'p1', branch_id: 'b2', quantity: 18 },
  ],
  created_at: '2026-01-01T00:00:00Z',
};

describe('QuickRestockModal', () => {
  it('displays branch-specific stock and accurate low-stock alert wording', () => {
    const { rerender } = render(
      <ToastProvider>
        <QuickRestockModal
          product={sampleProduct}
          isOpen
          onClose={vi.fn()}
          onRestock={vi.fn()}
          branches={[{ id: 'b1', name: 'Branch 1' }, { id: 'b2', name: 'Branch 2' }]}
          requireBranchSelection
          defaultBranchId="b1"
        />
      </ToastProvider>
    );

    expect(screen.getByText(/Still at or below the low-stock level \(5\)\./i)).toBeInTheDocument();

    rerender(
      <ToastProvider>
        <QuickRestockModal
          product={{
            ...sampleProduct,
            stocks: [{ id: 's1', product_id: 'p1', branch_id: 'b1', quantity: 10 }],
          }}
          isOpen
          onClose={vi.fn()}
          onRestock={vi.fn()}
          branches={[{ id: 'b1', name: 'Branch 1' }]}
          requireBranchSelection
          defaultBranchId="b1"
        />
      </ToastProvider>
    );

    expect(screen.getByText(/Great — this brings stock above the low-stock level \(5\)\./i)).toBeInTheDocument();
  });
});

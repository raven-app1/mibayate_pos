import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CashierDashboard from './CashierDashboard';
import { dbService } from '../lib/supabase';
import { Product, UserProfile } from '../types';

vi.mock('../lib/supabase', () => ({
  DEFAULT_BUSINESS_PROFILE: {
    name: 'Test Business',
    currency: 'Ks',
    tax_rate: 0
  },
  dbService: {
    products: {
      getAll: vi.fn()
    },
    business: {
      get: vi.fn().mockResolvedValue({
        name: 'Test Business',
        currency: 'Ks',
        tax_rate: 0
      })
    },
    sales: {
      getAllWithItems: vi.fn().mockResolvedValue([]),
      checkout: vi.fn()
    },
    saleDeleteRequests: {
      getAll: vi.fn().mockResolvedValue([]),
      create: vi.fn()
    }
  }
}));

vi.mock('../lib/realtimeSync', () => ({
  subscribeToDataChanges: vi.fn(() => vi.fn())
}));
vi.mock('./BarcodeScannerModal', () => ({
  default: ({ isOpen, onScan }: { isOpen: boolean; onScan: (code: string) => void }) => {
    if (!isOpen) return null;
    return (
      <div data-testid="mock-scanner-modal">
        <input
          data-testid="scanner-input"
          onChange={(e) => onScan(e.target.value)}
        />
      </div>
    );
  }
}));


const mockUser: UserProfile = {
  id: 'cashier-1',
  name: 'Test Cashier',
  email: 'cashier@pos.com',
  role: 'cashier',
  branch_id: 'branch-1',
  branch_name: 'Main Store',
  created_at: new Date().toISOString()
};

const mockProducts: Product[] = [
  {
    id: 'prod-in-stock-1',
    name: 'In Stock Apple',
    sku: 'APL-01',
    barcode: '111111',
    price: 500,
    cost: 300,
    stock: 10,
    category: 'Fruits',
    use_stock: true,
    min_stock_level: 2,
    created_at: ''
  },
  {
    id: 'prod-sold-out-1',
    name: 'Sold Out Banana',
    sku: 'BAN-01',
    barcode: '222222',
    price: 700,
    cost: 400,
    stock: 0,
    category: 'Fruits',
    use_stock: true,
    min_stock_level: 2,
    created_at: ''
  },
  {
    id: 'prod-sold-out-neg',
    name: 'Sold Out Cherry Negative',
    sku: 'CHE-01',
    barcode: '333333',
    price: 1200,
    cost: 800,
    stock: -3,
    category: 'Fruits',
    use_stock: true,
    min_stock_level: 2,
    created_at: ''
  },
  {
    id: 'prod-service-nostock',
    name: 'Delivery Service (No Stock Tracking)',
    sku: 'SRV-01',
    barcode: '444444',
    price: 1500,
    cost: 0,
    stock: 0,
    category: 'Services',
    use_stock: false,
    min_stock_level: 0,
    created_at: ''
  },
  {
    id: 'prod-drink-in-stock',
    name: 'Orange Juice Bottle',
    sku: 'OJ-01',
    barcode: '555555',
    price: 2000,
    cost: 1200,
    stock: 5,
    category: 'Beverages',
    use_stock: true,
    min_stock_level: 2,
    created_at: ''
  },
  {
    id: 'prod-drink-sold-out',
    name: 'Sold Out Cola Can',
    sku: 'COLA-01',
    barcode: '666666',
    price: 1000,
    cost: 600,
    stock: 0,
    category: 'Beverages',
    use_stock: true,
    min_stock_level: 2,
    created_at: ''
  }
];

describe('CashierDashboard sold-out items visibility & search behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dbService.products.getAll).mockResolvedValue(mockProducts);
  });

  it('displays sold out items by default and shows in-stock items first', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    // Wait for products to load
    await waitFor(() => {
      expect(screen.getByText('In Stock Apple')).toBeInTheDocument();
    });

    // Both in-stock and sold-out items should be visible
    expect(screen.getByText('In Stock Apple')).toBeInTheDocument();
    expect(screen.getByText('Orange Juice Bottle')).toBeInTheDocument();
    expect(screen.getByText('Delivery Service (No Stock Tracking)')).toBeInTheDocument();
    expect(screen.getByText('Sold Out Banana')).toBeInTheDocument();
    expect(screen.getByText('Sold Out Cherry Negative')).toBeInTheDocument();
    expect(screen.getByText('Sold Out Cola Can')).toBeInTheDocument();

    // Verify that sold-out items are disabled with Sold Out badge
    const bananaButton = screen.getByText('Sold Out Banana').closest('button');
    expect(bananaButton).toBeDisabled();
    expect(screen.getAllByText('Sold Out').length).toBe(3);

    // Verify order: in-stock items appear before sold-out items
    const productButtons = screen.getAllByRole('button').filter(btn => btn.classList.contains('android-card'));
    const productNames = productButtons.map(btn => btn.querySelector('span')?.textContent);

    const inStockAppleIdx = productNames.indexOf('In Stock Apple');
    const orangeJuiceIdx = productNames.indexOf('Orange Juice Bottle');
    const deliveryServiceIdx = productNames.indexOf('Delivery Service (No Stock Tracking)');
    const soldOutBananaIdx = productNames.indexOf('Sold Out Banana');
    const soldOutCherryIdx = productNames.indexOf('Sold Out Cherry Negative');
    const soldOutColaIdx = productNames.indexOf('Sold Out Cola Can');

    // All in-stock/service items must appear before all sold-out items
    expect(inStockAppleIdx).toBeLessThan(soldOutBananaIdx);
    expect(orangeJuiceIdx).toBeLessThan(soldOutBananaIdx);
    expect(deliveryServiceIdx).toBeLessThan(soldOutBananaIdx);
    expect(inStockAppleIdx).toBeLessThan(soldOutCherryIdx);
    expect(inStockAppleIdx).toBeLessThan(soldOutColaIdx);
  });

  it('displays sold out items when search query is active / not empty, with in-stock first', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('In Stock Apple')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/search products by name/i);
    fireEvent.change(searchInput, { target: { value: 'Sold Out' } });

    // Sold out products matching the search query should be rendered
    await waitFor(() => {
      expect(screen.getByText('Sold Out Banana')).toBeInTheDocument();
      expect(screen.getByText('Sold Out Cherry Negative')).toBeInTheDocument();
      expect(screen.getByText('Sold Out Cola Can')).toBeInTheDocument();
    });

    // Products not matching the search query should be filtered out
    expect(screen.queryByText('In Stock Apple')).not.toBeInTheDocument();
    expect(screen.queryByText('Orange Juice Bottle')).not.toBeInTheDocument();

    // Verify the sold-out items have Sold Out badge and disabled state
    const bananaButton = screen.getByText('Sold Out Banana').closest('button');
    expect(bananaButton).toBeDisabled();
  });

  it('displays both in-stock and sold-out items during category browsing, with in-stock items first', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Orange Juice Bottle')).toBeInTheDocument();
    });

    // Select 'Beverages' category by opening the dropdown
    const categoryButton = screen.getByText('All Categories').closest('button');
    if (categoryButton) {
      fireEvent.click(categoryButton);
      const beverageOption = screen.getByText('Beverages');
      fireEvent.click(beverageOption);
    }

    await waitFor(() => {
      // In-stock item in Beverages is shown
      expect(screen.getByText('Orange Juice Bottle')).toBeInTheDocument();
      // Sold-out item in Beverages is ALSO shown
      expect(screen.getByText('Sold Out Cola Can')).toBeInTheDocument();
      // Items from other categories are NOT shown
      expect(screen.queryByText('In Stock Apple')).not.toBeInTheDocument();
    });

    // In-stock item appears before sold out item
    const productButtons = screen.getAllByRole('button').filter(btn => btn.classList.contains('android-card'));
    const productNames = productButtons.map(btn => btn.querySelector('span')?.textContent);
    expect(productNames.indexOf('Orange Juice Bottle')).toBeLessThan(productNames.indexOf('Sold Out Cola Can'));

    // Sold out cola can is disabled with Sold Out badge
    const colaButton = screen.getByText('Sold Out Cola Can').closest('button');
    expect(colaButton).toBeDisabled();
  });

  it('shows sold out items matching search even within a selected category', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Orange Juice Bottle')).toBeInTheDocument();
    });

    // Select 'Beverages' category
    const categoryButton = screen.getByText('All Categories').closest('button');
    if (categoryButton) {
      fireEvent.click(categoryButton);
      const beverageOption = screen.getByText('Beverages');
      fireEvent.click(beverageOption);
    }

    const searchInput = screen.getByPlaceholderText(/search products by name/i);
    fireEvent.change(searchInput, { target: { value: 'Cola' } });

    await waitFor(() => {
      expect(screen.getByText('Sold Out Cola Can')).toBeInTheDocument();
    });
  });

  it('allows adding in-stock and non-stock-tracked items to cart, but prevents sold-out items', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('In Stock Apple')).toBeInTheDocument();
    });

    // Verify that non-stock tracked item shows 'In Stock' badge rather than '0 left'
    const deliveryServiceBtn = screen.getByText('Delivery Service (No Stock Tracking)').closest('button');
    expect(deliveryServiceBtn).toBeInTheDocument();
    expect(deliveryServiceBtn).not.toBeDisabled();
    expect(screen.getByText('In Stock')).toBeInTheDocument();
    expect(screen.queryByText('0 left')).not.toBeInTheDocument();

    // Add in-stock product
    fireEvent.click(screen.getByText('In Stock Apple'));
    // Add non-stock tracked product
    fireEvent.click(screen.getByText('Delivery Service (No Stock Tracking)'));

    // Verify cart header
    expect(screen.getByText('2 items selected')).toBeInTheDocument();
  });

  it('renders Sold Out badge and disables click when searching for 0-stock tracked items', async () => {
    render(<CashierDashboard user={mockUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('In Stock Apple')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/search products by name/i);
    fireEvent.change(searchInput, { target: { value: 'Banana' } });

    await waitFor(() => {
      expect(screen.getByText('Sold Out Banana')).toBeInTheDocument();
    });

    const bananaBtn = screen.getByText('Sold Out Banana').closest('button');
    expect(bananaBtn).toBeDisabled();
    expect(screen.getByText('Sold Out')).toBeInTheDocument();
    expect(screen.queryByText('0 left')).not.toBeInTheDocument();

    // Clicking disabled button should not add to cart
    fireEvent.click(bananaBtn!);
    expect(screen.getByText('Cart is empty')).toBeInTheDocument();
  });
});

describe('CashierDashboard multi-branch product stock isolation', () => {
  const branch1Cashier: UserProfile = {
    id: 'cashier-b1',
    name: 'Downtown Cashier',
    email: 'b1@pos.com',
    role: 'cashier',
    branch_id: 'branch-1',
    branch_name: 'Downtown',
    created_at: new Date().toISOString()
  };

  const branch2Cashier: UserProfile = {
    id: 'cashier-b2',
    name: 'Airport Cashier',
    email: 'b2@pos.com',
    role: 'cashier',
    branch_id: 'branch-2',
    branch_name: 'Airport',
    created_at: new Date().toISOString()
  };

  const multiBranchProducts: Product[] = [
    {
      id: 'prod-shared-1',
      name: 'Shared MultiBranch T-Shirt',
      sku: 'SHIRT-01',
      barcode: '888001',
      price: 15000,
      cost: 8000,
      stock: 25, // Total across all branches: 5 (b1) + 20 (b2)
      stocks: [
        { id: 's-1', product_id: 'prod-shared-1', branch_id: 'branch-1', quantity: 5 },
        { id: 's-2', product_id: 'prod-shared-1', branch_id: 'branch-2', quantity: 20 }
      ],
      category: 'Apparel',
      use_stock: true,
      min_stock_level: 2,
      created_at: ''
    },
    {
      id: 'prod-b2-only',
      name: 'Airport Exclusive Denim Pants',
      sku: 'PANTS-01',
      barcode: '888002',
      price: 25000,
      cost: 15000,
      stock: 30, // In branch 2 only, no stock entry for branch 1
      stocks: [
        { id: 's-3', product_id: 'prod-b2-only', branch_id: 'branch-2', quantity: 30 }
      ],
      category: 'Apparel',
      use_stock: true,
      min_stock_level: 5,
      created_at: ''
    },
    {
      id: 'prod-b1-zero',
      name: 'Downtown Running Shoes',
      sku: 'SHOES-01',
      barcode: '888003',
      price: 45000,
      cost: 30000,
      stock: 15, // 0 in b1, 15 in b2
      stocks: [
        { id: 's-4', product_id: 'prod-b1-zero', branch_id: 'branch-1', quantity: 0 },
        { id: 's-5', product_id: 'prod-b1-zero', branch_id: 'branch-2', quantity: 15 }
      ],
      category: 'Footwear',
      use_stock: true,
      min_stock_level: 3,
      created_at: ''
    },
    {
      id: 'prod-nostock-service',
      name: 'Shoe Cleaning Service',
      sku: 'SRV-CLEAN',
      barcode: '888004',
      price: 5000,
      cost: 500,
      stock: 0,
      category: 'Services',
      use_stock: false,
      min_stock_level: 0,
      created_at: ''
    },
    {
      id: 'prod-legacy-b2',
      name: 'Legacy Airport Souvenir',
      sku: 'SOUV-01',
      barcode: '888005',
      price: 8000,
      cost: 4000,
      stock: 10,
      branch_id: 'branch-2', // legacy product tied to branch-2, no stocks array
      category: 'Souvenirs',
      use_stock: true,
      min_stock_level: 2,
      created_at: ''
    },
    {
      id: 'prod-legacy-b1',
      name: 'Legacy Downtown Mug',
      sku: 'MUG-01',
      barcode: '888006',
      price: 6000,
      cost: 2500,
      stock: 8,
      branch_id: 'branch-1', // legacy product tied to branch-1, no stocks array
      category: 'Souvenirs',
      use_stock: true,
      min_stock_level: 2,
      created_at: ''
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dbService.products.getAll).mockResolvedValue(multiBranchProducts);
  });

  it('strictly displays Branch-1 stock, showing in-stock items first and Branch-1 sold-out items as Sold Out', async () => {
    render(<CashierDashboard user={branch1Cashier} onLogout={vi.fn()} />);

    // In Branch 1, Shared T-Shirt has 5 left
    await waitFor(() => {
      expect(screen.getByText('Shared MultiBranch T-Shirt')).toBeInTheDocument();
      expect(screen.getByText('5 left')).toBeInTheDocument();
    });

    // In Branch 1, Airport Exclusive Denim Pants (30 in b2, 0 in b1), Downtown Running Shoes (0 in b1), and Legacy Airport Souvenir (b2 only) are sold out
    // They should be visible in cashier terminal with Sold Out badges
    expect(screen.getByText('Airport Exclusive Denim Pants')).toBeInTheDocument();
    expect(screen.getByText('Downtown Running Shoes')).toBeInTheDocument();
    expect(screen.getByText('Legacy Airport Souvenir')).toBeInTheDocument();

    // Verify sold out buttons are disabled
    expect(screen.getByText('Airport Exclusive Denim Pants').closest('button')).toBeDisabled();
    expect(screen.getByText('Downtown Running Shoes').closest('button')).toBeDisabled();
    expect(screen.getByText('Legacy Airport Souvenir').closest('button')).toBeDisabled();

    // Legacy Downtown Mug (branch-1) is visible with 8 left
    expect(screen.getByText('Legacy Downtown Mug')).toBeInTheDocument();
    expect(screen.getByText('8 left')).toBeInTheDocument();

    // Unlimited Service is visible
    expect(screen.getByText('Shoe Cleaning Service')).toBeInTheDocument();

    // Verify order: in-stock items appear first before sold out items
    const productButtons = screen.getAllByRole('button').filter(btn => btn.classList.contains('android-card'));
    const productNames = productButtons.map(btn => btn.querySelector('span')?.textContent);

    const tShirtIdx = productNames.indexOf('Shared MultiBranch T-Shirt');
    const mugIdx = productNames.indexOf('Legacy Downtown Mug');
    const serviceIdx = productNames.indexOf('Shoe Cleaning Service');
    const pantsIdx = productNames.indexOf('Airport Exclusive Denim Pants');
    const shoesIdx = productNames.indexOf('Downtown Running Shoes');
    const souvenirIdx = productNames.indexOf('Legacy Airport Souvenir');

    expect(tShirtIdx).toBeLessThan(pantsIdx);
    expect(mugIdx).toBeLessThan(pantsIdx);
    expect(serviceIdx).toBeLessThan(pantsIdx);
    expect(tShirtIdx).toBeLessThan(shoesIdx);
    expect(tShirtIdx).toBeLessThan(souvenirIdx);
  });

  it('shows Sold Out badge and disables adding to cart when searching for other branch items', async () => {
    render(<CashierDashboard user={branch1Cashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Shared MultiBranch T-Shirt')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText(/search products by name/i);
    fireEvent.change(searchInput, { target: { value: 'Pants' } });

    await waitFor(() => {
      expect(screen.getByText('Airport Exclusive Denim Pants')).toBeInTheDocument();
    });

    // It should have Sold Out badge and be disabled
    const pantsButton = screen.getByText('Airport Exclusive Denim Pants').closest('button');
    expect(pantsButton).toBeDisabled();
    expect(screen.getByText('Sold Out')).toBeInTheDocument();
  });

  it('allows Branch-2 cashier to see Branch-2 items with in-stock items first and sold-out items last', async () => {
    render(<CashierDashboard user={branch2Cashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      // Shared T-Shirt has 20 in Branch 2
      expect(screen.getByText('Shared MultiBranch T-Shirt')).toBeInTheDocument();
      expect(screen.getByText('20 left')).toBeInTheDocument();

      // Airport Exclusive Denim Pants has 30 in Branch 2 -> visible and in stock
      expect(screen.getByText('Airport Exclusive Denim Pants')).toBeInTheDocument();
      expect(screen.getByText('30 left')).toBeInTheDocument();

      // Downtown Running Shoes has 15 in Branch 2 -> visible and in stock
      expect(screen.getByText('Downtown Running Shoes')).toBeInTheDocument();
      expect(screen.getByText('15 left')).toBeInTheDocument();

      // Legacy Airport Souvenir is visible with 10 left
      expect(screen.getByText('Legacy Airport Souvenir')).toBeInTheDocument();
      expect(screen.getByText('10 left')).toBeInTheDocument();
    });

    // Legacy Downtown Mug belongs to Branch-1, so it is sold out in Branch-2 but visible
    expect(screen.getByText('Legacy Downtown Mug')).toBeInTheDocument();
    const mugButton = screen.getByText('Legacy Downtown Mug').closest('button');
    expect(mugButton).toBeDisabled();

    // Verify in-stock items come before sold out items in Branch-2
    const productButtons = screen.getAllByRole('button').filter(btn => btn.classList.contains('android-card'));
    const productNames = productButtons.map(btn => btn.querySelector('span')?.textContent);
    const mugIdx = productNames.indexOf('Legacy Downtown Mug');
    const denimIdx = productNames.indexOf('Airport Exclusive Denim Pants');
    expect(denimIdx).toBeLessThan(mugIdx);

    // Branch 2 cashier can add Denim Pants to cart
    fireEvent.click(screen.getByText('Airport Exclusive Denim Pants'));
    expect(screen.getByText('1 items selected')).toBeInTheDocument();
  });

  it('enforces branch-specific stock limits when adding items to cart', async () => {
    render(<CashierDashboard user={branch1Cashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Shared MultiBranch T-Shirt')).toBeInTheDocument();
    });

    const shirtBtn = screen.getByText('Shared MultiBranch T-Shirt');

    // Click 5 times (Branch 1 only has 5 in stock, even though Branch 2 has 20 and total stock is 25)
    for (let i = 0; i < 5; i++) {
      fireEvent.click(shirtBtn);
    }

    // Cart should have quantity 5
    expect(screen.getByText('5 items selected')).toBeInTheDocument();

    // 6th click should NOT increase quantity
    fireEvent.click(shirtBtn);
    expect(screen.getByText('5 items selected')).toBeInTheDocument();
  });

  it('prevents adding other branch stock via barcode scan and allows valid branch stock', async () => {
    render(<CashierDashboard user={branch1Cashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Shared MultiBranch T-Shirt')).toBeInTheDocument();
    });

    // Open barcode scanner modal
    const scanBtn = screen.getByTitle('Scan barcode with camera');
    fireEvent.click(scanBtn);

    const scannerInput = screen.getByTestId('scanner-input');

    // Scan barcode 888002 (Pants with 0 stock in Branch-1, 30 in Branch-2)
    fireEvent.change(scannerInput, { target: { value: '888002' } });

    // Cart should still be empty (0 items selected)
    expect(screen.getByText('0 items selected')).toBeInTheDocument();
    // Scan barcode 888001 (Shirt with 5 in Branch-1)
    fireEvent.change(scannerInput, { target: { value: '888001' } });

    // Cart should now have 1 item
    expect(screen.getByText('1 items selected')).toBeInTheDocument();
  });
});

describe('CashierDashboard barcode normalization and keyboard-wedge Enter', () => {
  const cashierUser: UserProfile = {
    id: 'cashier-bc-1',
    name: 'Barcode Tester',
    email: 'bc@pos.com',
    role: 'cashier',
    branch_id: 'branch-1',
    branch_name: 'Main Store',
    created_at: new Date().toISOString()
  };

  const barcodeProducts: Product[] = [
    {
      id: 'prod-bc-1',
      name: 'Cola Can',
      sku: 'COL-01',
      barcode: '888001',
      price: 1000,
      cost: 600,
      stock: 10,
      category: 'Drinks',
      use_stock: true,
      min_stock_level: 1,
      created_at: ''
    },
    {
      id: 'prod-bc-2',
      name: 'Upc Snack',
      sku: 'SNK-01',
      barcode: '0012345678905',
      price: 1500,
      cost: 900,
      stock: 10,
      category: 'Snacks',
      use_stock: true,
      min_stock_level: 1,
      created_at: ''
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dbService.products.getAll).mockResolvedValue(barcodeProducts);
    vi.mocked(dbService.business.get).mockResolvedValue({
      name: 'Test Store',
      currency: 'Ks',
      tax_rate: 0
    });
    vi.mocked(dbService.sales.getAllWithItems).mockResolvedValue([]);
    vi.mocked(dbService.saleDeleteRequests.getAll).mockResolvedValue([]);
  });

  it('matches padded codes and 12-digit UPC scans against stored 13-digit values', async () => {
    render(<CashierDashboard user={cashierUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Cola Can')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTitle('Scan barcode with camera'));
    const scannerInput = screen.getByTestId('scanner-input');

    fireEvent.change(scannerInput, { target: { value: ' 888001 ' } });
    expect(screen.getByText('1 items selected')).toBeInTheDocument();

    fireEvent.change(scannerInput, { target: { value: '012345678905' } });
    expect(screen.getByText('2 items selected')).toBeInTheDocument();
  });

  it('adds matched barcode on Enter and leaves non-matching text search untouched', async () => {
    render(<CashierDashboard user={cashierUser} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Cola Can')).toBeInTheDocument();
    });

    const searchInput = screen.getByPlaceholderText('Search products by name, SKU, or barcode...') as HTMLInputElement;

    fireEvent.change(searchInput, { target: { value: 'apple' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(screen.getByText('0 items selected')).toBeInTheDocument();
    expect(searchInput.value).toBe('apple');
    expect(screen.queryByText(/No product found for barcode/i)).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: ' 888001 ' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(screen.getByText('1 items selected')).toBeInTheDocument();
    expect(searchInput.value).toBe('');
  });
});

describe('CashierDashboard tax check / uncheck functionality', () => {
  const taxCashier: UserProfile = {
    id: 'cashier-tax-1',
    name: 'Tax Tester',
    email: 'taxtester@pos.com',
    role: 'cashier',
    branch_id: 'branch-1',
    branch_name: 'Main Store',
    created_at: new Date().toISOString()
  };

  const taxProduct: Product = {
    id: 'prod-tax-test',
    name: 'Taxable Goods',
    sku: 'TAX-01',
    barcode: '999999',
    price: 1000,
    cost: 500,
    stock: 10,
    category: 'General',
    use_stock: true,
    min_stock_level: 1,
    created_at: ''
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dbService.products.getAll).mockResolvedValue([taxProduct]);
    vi.mocked(dbService.business.get).mockResolvedValue({
      name: 'Tax Test Store',
      currency: 'Ks',
      tax_rate: 5
    });
    vi.mocked(dbService.sales.getAllWithItems).mockResolvedValue([]);
    vi.mocked(dbService.saleDeleteRequests.getAll).mockResolvedValue([]);
  });

  it('renders tax checkbox unchecked by default and adds tax only when checked', async () => {
    render(<CashierDashboard user={taxCashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Taxable Goods')).toBeInTheDocument();
    });

    // Add 1 item (price: 1000)
    fireEvent.click(screen.getByText('Taxable Goods'));

    // Checkbox should be present, unchecked by default
    const checkbox = screen.getByTestId('tax-checkbox') as HTMLInputElement;
    expect(checkbox).toBeInTheDocument();
    expect(checkbox.checked).toBe(false);

    // Total Due should be 1,000 Ks without tax
    expect(screen.getAllByText('1,000 Ks').length).toBeGreaterThan(0);

    // Check tax
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);

    // Tax (5%) of 1,000 is 50 Ks -> Total Due 1,050 Ks
    await waitFor(() => {
      expect(screen.getByText('50 Ks')).toBeInTheDocument();
      expect(screen.getAllByText('1,050 Ks').length).toBeGreaterThan(0);
    });

    // Uncheck tax
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);

    // Total Due returns to 1,000 Ks and tax amount to 0 Ks
    await waitFor(() => {
      expect(screen.getByText('0 Ks')).toBeInTheDocument();
      expect(screen.queryAllByText('1,050 Ks').length).toBe(0);
    });
  });

  it('passes tax amount to checkout when checked and resets to unchecked on next order', async () => {
    const mockCheckout = vi.fn().mockResolvedValue({
      id: 'sale-test-1',
      cashier_id: taxCashier.id,
      cashier_name: taxCashier.name,
      branch_id: taxCashier.branch_id,
      branch_name: taxCashier.branch_name,
      total_amount: 1050,
      discount: 0,
      payment_method: 'cash',
      created_at: new Date().toISOString(),
      items: [{
        id: 'item-1',
        sale_id: 'sale-test-1',
        product_id: taxProduct.id,
        product_name: taxProduct.name,
        quantity: 1,
        unit_price: 1000,
        unit_cost: 500,
        total: 1000
      }]
    });
    vi.mocked(dbService.sales.checkout).mockImplementation(mockCheckout);

    render(<CashierDashboard user={taxCashier} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Taxable Goods')).toBeInTheDocument();
    });

    // Add item to cart
    fireEvent.click(screen.getByText('Taxable Goods'));

    // Check tax box
    const checkbox = screen.getByTestId('tax-checkbox') as HTMLInputElement;
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);

    // Submit checkout
    const checkoutBtn = screen.getByText(/Process Checkout/i);
    fireEvent.click(checkoutBtn);

    await waitFor(() => {
      expect(mockCheckout).toHaveBeenCalledWith(
        expect.any(Array),
        'cash',
        0,
        taxCashier,
        { name: '', phone: '' },
        50,
        { applyTax: true, idempotencyKey: expect.any(String) }
      );
      // Receipt should show
      expect(screen.getByText('New Sale')).toBeInTheDocument();
    });

    // Start New Sale
    fireEvent.click(screen.getByText('New Sale'));

    // Add another item
    fireEvent.click(screen.getByText('Taxable Goods'));

    // Checkbox MUST be unchecked by default for next order
    const nextCheckbox = screen.getByTestId('tax-checkbox') as HTMLInputElement;
    expect(nextCheckbox.checked).toBe(false);
  });
});

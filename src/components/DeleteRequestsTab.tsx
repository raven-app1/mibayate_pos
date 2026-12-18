import React, { useState, useEffect, useMemo } from 'react';
import { dbService } from '../lib/supabase';
import { subscribeToDataChanges } from '../lib/realtimeSync';
import { SaleDeleteRequest, Branch, UserProfile, SaleWithItems } from '../types';
import { formatCurrency } from '../utils/format';
import { useToast } from '../utils/toast';
import { useBackDismiss } from '../lib/backNavigation';
import { Search, Filter, RefreshCw, CheckCircle, XCircle, Clock, AlertTriangle, ChevronDown, ChevronUp, FileText, Check, X } from 'lucide-react';

import FilterDrawer from './FilterDrawer';
import { Building2 } from 'lucide-react';

interface DeleteRequestsTabProps {
  user: UserProfile;
  branches: Branch[];
  selectedBranchId: string;
  onDataChanged?: () => void;
}

export default function DeleteRequestsTab({ user, branches, selectedBranchId, onDataChanged }: DeleteRequestsTabProps) {
  const { toast } = useToast();
  const [requests, setRequests] = useState<SaleDeleteRequest[]>([]);
  const [sales, setSales] = useState<SaleWithItems[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [expandedRequestId, setExpandedRequestId] = useState<string | null>(null);
  const [showFilterDrawer, setShowFilterDrawer] = useState(false);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (statusFilter !== 'pending') count++;
    if (searchQuery.trim()) count++;
    return count;
  }, [statusFilter, searchQuery]);

  const resetFilters = () => {
    setStatusFilter('pending');
    setSearchQuery('');
  };

  const [confirmApproveModal, setConfirmApproveModal] = useState<SaleDeleteRequest | null>(null);
  const [confirmRejectModal, setConfirmRejectModal] = useState<SaleDeleteRequest | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const closeApproveModal = () => {
    if (!isProcessing) setConfirmApproveModal(null);
  };
  const closeRejectModal = () => {
    if (isProcessing) return;
    setConfirmRejectModal(null);
    setRejectionReason('');
  };

  useBackDismiss(confirmApproveModal !== null, closeApproveModal);
  useBackDismiss(confirmRejectModal !== null, closeRejectModal);

  const getSaleRef = (req: SaleDeleteRequest) => req.original_sale_id || req.sale_id || '';
  const getSaleRefLabel = (req: SaleDeleteRequest) => {
    const ref = getSaleRef(req);
    return ref ? `#${ref.slice(0, 8)}` : 'Legacy';
  };

  const loadRequestsData = async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const [allReqs, allSales] = await Promise.all([
        dbService.saleDeleteRequests.getAll(),
        dbService.sales.getAllWithItems()
      ]);
      setRequests(Array.isArray(allReqs) ? allReqs : []);
      setSales(Array.isArray(allSales) ? allSales : []);
      setLoadError(null);
    } catch (err: any) {
      console.error('Failed to load delete requests:', err);
      setLoadError(err?.message || 'Failed to load delete requests. Showing previous data.');
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  useEffect(() => {
    loadRequestsData(false);
    const unsubscribe = subscribeToDataChanges(() => {
      loadRequestsData(true);
    });
    return unsubscribe;
  }, []);

  const handleApprove = async () => {
    if (!confirmApproveModal || isProcessing) return;
    setIsProcessing(true);
    try {
      await dbService.saleDeleteRequests.approve(confirmApproveModal.id);
      const saleIdLabel = getSaleRefLabel(confirmApproveModal);
      toast(`Delete request for Sale ${saleIdLabel} approved and items restored to inventory!`, 'success');
      setConfirmApproveModal(null);
      await loadRequestsData();
      if (onDataChanged) onDataChanged();
    } catch (err: any) {
      toast(err.message || 'Failed to approve request.', 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReject = async () => {
    if (!confirmRejectModal || isProcessing) return;
    setIsProcessing(true);
    try {
      await dbService.saleDeleteRequests.reject(confirmRejectModal.id, rejectionReason);
      const saleIdLabel = getSaleRefLabel(confirmRejectModal);
      toast(`Delete request for Sale ${saleIdLabel} rejected.`, 'info');
      setConfirmRejectModal(null);
      setRejectionReason('');
      await loadRequestsData();
      if (onDataChanged) onDataChanged();
    } catch (err: any) {
      toast(err.message || 'Failed to reject request.', 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const filteredRequests = useMemo(() => {
    if (!Array.isArray(requests)) return [];
    return requests.filter(req => {
      if (!req) return false;
      const matchesBranch = selectedBranchId === 'all' || req.branch_id === selectedBranchId;
      const matchesStatus = req.status === statusFilter;
      const q = searchQuery.toLowerCase().trim();
      const cashierName = req.cashier_name || '';
      const saleId = getSaleRef(req) || 'legacy';
      const reason = req.reason || '';
      const matchesSearch = !q || (
        cashierName.toLowerCase().includes(q) ||
        saleId.toLowerCase().includes(q) ||
        reason.toLowerCase().includes(q)
      );
      return matchesBranch && matchesStatus && matchesSearch;
    });
  }, [requests, selectedBranchId, statusFilter, searchQuery]);

  const counts = useMemo(() => {
    if (!Array.isArray(requests)) return { pending: 0, approved: 0, rejected: 0 };
    const branchReqs = selectedBranchId === 'all' ? requests : requests.filter(r => r && r.branch_id === selectedBranchId);
    return {
      pending: branchReqs.filter(r => r && r.status === 'pending').length,
      approved: branchReqs.filter(r => r && r.status === 'approved').length,
      rejected: branchReqs.filter(r => r && r.status === 'rejected').length,
    };
  }, [requests, selectedBranchId]);

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200/80 shadow-premium flex items-center justify-between">
          <div>
            <span className="text-slate-400 text-[9px] sm:text-[10px] uppercase tracking-wider font-bold block">Pending</span>
            <h3 className="text-base sm:text-xl font-extrabold text-slate-900 mt-0.5">{counts.pending}</h3>
          </div>
          <div className="p-2 sm:p-3 bg-slate-100 text-slate-900 rounded-xl relative shrink-0">
            <Clock className="w-4 h-4 sm:w-5 sm:h-5" />
            {counts.pending > 0 && (
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-black rounded-full animate-ping" />
            )}
          </div>
        </div>

        <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200/80 shadow-premium flex items-center justify-between">
          <div>
            <span className="text-slate-400 text-[9px] sm:text-[10px] uppercase tracking-wider font-bold block">Approved</span>
            <h3 className="text-base sm:text-xl font-extrabold text-slate-900 mt-0.5">{counts.approved}</h3>
          </div>
          <div className="p-2 sm:p-3 bg-slate-100 text-slate-800 rounded-xl shrink-0">
            <CheckCircle className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>

        <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200/80 shadow-premium flex items-center justify-between">
          <div>
            <span className="text-slate-400 text-[9px] sm:text-[10px] uppercase tracking-wider font-bold block">Rejected</span>
            <h3 className="text-base sm:text-xl font-extrabold text-red-600 mt-0.5">{counts.rejected}</h3>
          </div>
          <div className="p-2 sm:p-3 bg-red-50 text-red-600 rounded-xl shrink-0">
            <XCircle className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
        </div>
      </div>

      <div className="bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200/80 shadow-premium space-y-3.5">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center bg-slate-100 rounded-xl p-1 w-full">
            {(['pending', 'approved', 'rejected'] as const).map(st => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`flex-1 py-2 px-2 rounded-lg text-xs font-bold capitalize transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  statusFilter === st ? 'bg-slate-900 text-white shadow-2xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <span>{st}</span>
                {counts[st] > 0 && (
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                    statusFilter === st ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {counts[st]}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full">
            <div className="relative flex-1">
              <Search className="absolute inset-y-0 left-0 pl-3 w-4 h-4 my-auto text-slate-400 pointer-events-none" />
              <input
                type="text"
                placeholder="Search cashier, sale ID, reason..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 focus:outline-none focus:border-slate-900"
              />
            </div>

            <button
              onClick={() => setShowFilterDrawer(true)}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border transition-all cursor-pointer shadow-2xs shrink-0 ${
                activeFilterCount > 0
                  ? 'bg-black text-white border-black'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Filters</span>
              {activeFilterCount > 0 && (
                <span className="w-4.5 h-4.5 rounded-full bg-white text-black text-[10px] font-black flex items-center justify-center">
                  {activeFilterCount}
                </span>
              )}
            </button>

            <button
              onClick={loadRequestsData}
              className="p-2 text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer shrink-0 transition-colors"
              title="Refresh requests"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <FilterDrawer
          isOpen={showFilterDrawer}
          onClose={() => setShowFilterDrawer(false)}
          title="Delete Request Filters"
          subtitle="Filter pending, approved, and rejected requests"
          activeCount={activeFilterCount}
          onReset={resetFilters}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">Status</label>
              <div className="grid grid-cols-3 gap-2">
                {(['pending', 'approved', 'rejected'] as const).map(st => (
                  <button
                    key={st}
                    onClick={() => setStatusFilter(st)}
                    className={`py-2 px-2 rounded-xl text-xs font-bold capitalize transition-all cursor-pointer text-center ${
                      statusFilter === st
                        ? 'bg-black text-white shadow-xs'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-slate-100">
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">Search</label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Cashier, sale ID, reason..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:border-black focus:bg-white"
                />
              </div>
            </div>
          </div>
        </FilterDrawer>

        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-12">
            <div className="w-7 h-7 border-[3px] border-gray-900/20 border-t-gray-900 rounded-full animate-spin" />
            <span className="text-slate-400 text-xs mt-2.5">Loading delete requests...</span>
          </div>
        ) : filteredRequests.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-slate-400">
            <FileText className="w-10 h-10 text-slate-200 mb-2" />
            <p className="text-sm font-semibold text-slate-600">No {statusFilter} delete requests</p>
            <p className="text-xs text-slate-400 mt-0.5">Requests matching this filter will show up here.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {loadError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{loadError}</span>
              </div>
            )}
            {filteredRequests.map((req) => {
              if (!req) return null;
              const matchedSale = req.sale_id && Array.isArray(sales) ? sales.find(s => s && s.id === req.sale_id) : undefined;
              const saleItems = (matchedSale && matchedSale.items && matchedSale.items.length > 0) ? matchedSale.items : (req.items || []);
              const isExpanded = expandedRequestId === req.id;
              const saleIdDisplay = getSaleRefLabel(req);

              return (
                <div key={req.id} className="android-card p-3.5 sm:p-4 border border-slate-200/90 rounded-2xl bg-white space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center font-bold shrink-0 ${
                        req.status === 'pending' ? 'bg-slate-100 text-slate-800' :
                        req.status === 'approved' ? 'bg-slate-900 text-white' :
                        'bg-red-100 text-red-600'
                      }`}>
                        {req.status === 'pending' ? <Clock className="w-4 h-4 sm:w-5 sm:h-5" /> :
                         req.status === 'approved' ? <Check className="w-4 h-4 sm:w-5 sm:h-5" /> :
                         <X className="w-4 h-4 sm:w-5 sm:h-5" />}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-extrabold text-slate-900 text-xs sm:text-sm">Sale {saleIdDisplay}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            req.status === 'pending' ? 'bg-slate-100 text-slate-800 border border-slate-200' :
                            req.status === 'approved' ? 'bg-slate-900 text-white' :
                            'bg-red-100 text-red-600 border border-red-200'
                          }`}>
                            {req.status === 'pending' ? 'Pending' :
                             req.status === 'approved' ? 'Approved' :
                             'Rejected'}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                          Requested by <strong className="text-slate-800">{req.cashier_name || 'Cashier'}</strong> {req.branch_name ? `(${req.branch_name})` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="font-mono text-sm sm:text-base font-extrabold text-slate-900 block">{formatCurrency(req.total_amount)}</span>
                      <span className="text-[10px] text-slate-400 font-medium block">{req.requested_at ? new Date(req.requested_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                    </div>
                  </div>

                  {req.reason && (
                    <div className="p-2.5 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                      <span className="font-bold text-slate-700 block text-[10px] uppercase tracking-wider mb-0.5">Reason:</span>
                      <span className="text-slate-600">{req.reason}</span>
                    </div>
                  )}

                  {req.status !== 'pending' && req.reviewed_by && (
                    <div className="text-[11px] text-slate-400 flex items-center gap-1.5 pt-0.5 flex-wrap">
                      <span>Reviewed by <strong className="text-slate-600">{req.reviewed_by}</strong> on {req.reviewed_at ? new Date(req.reviewed_at).toLocaleString() : ''}</span>
                      {req.rejection_reason && <span className="text-red-500 font-semibold">• Reason: {req.rejection_reason}</span>}
                    </div>
                  )}

                  {req.status === 'pending' && (
                    <div className="flex items-center gap-2 pt-1 border-t border-slate-100">
                      <button
                        onClick={() => setConfirmRejectModal(req)}
                        className="flex-1 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 font-bold text-xs rounded-xl transition-all cursor-pointer text-center"
                      >
                        Reject
                      </button>
                      <button
                        onClick={() => setConfirmApproveModal(req)}
                        className="flex-1 sm:flex-initial py-2.5 px-3 bg-slate-900 hover:bg-black text-white font-bold text-xs rounded-xl shadow-xs transition-all cursor-pointer text-center"
                      >
                        Approve & Restore Stock
                      </button>
                    </div>
                  )}

                  {saleItems && saleItems.length > 0 && (
                    <div className={req.status === 'pending' ? 'pt-0' : 'pt-1 border-t border-slate-100'}>
                      <button
                        onClick={() => setExpandedRequestId(isExpanded ? null : req.id)}
                        className="text-[11px] font-bold text-slate-600 hover:text-slate-900 flex items-center justify-between w-full cursor-pointer py-1"
                      >
                        <span>Sale Items ({saleItems.length})</span>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-slate-400">{isExpanded ? 'Hide' : 'Show'}</span>
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </div>
                      </button>

                      {isExpanded && (
                        <div className="mt-2 p-2.5 bg-slate-50 rounded-xl border border-slate-100 space-y-2 text-xs">
                          {saleItems.map((item, idx) => (
                            <div key={item.id || idx} className="flex items-center justify-between text-slate-700 font-medium">
                              <span>{item.product_name} <strong className="font-mono text-slate-900">x{item.quantity}</strong></span>
                              <span className="font-mono text-slate-900 font-semibold">{formatCurrency(item.total)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Approve Confirmation Modal */}
      {confirmApproveModal && (
        <div className="bottom-sheet-overlay" onClick={closeApproveModal}>
          <div className="bottom-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="pt-3 pb-2">
              <div className="pull-indicator" />
            </div>
            <div className="px-4 pb-3 flex items-center justify-between border-b border-slate-100">
              <h4 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <CheckCircle className="w-4 h-4 text-slate-900" />
                Confirm Approve Sale Deletion
              </h4>
              <button onClick={closeApproveModal} disabled={isProcessing} className="p-2 text-slate-400 hover:text-slate-600 rounded-xl cursor-pointer disabled:opacity-50">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1">
                <p className="font-bold text-slate-900">Sale {getSaleRefLabel(confirmApproveModal)} — {formatCurrency(confirmApproveModal.total_amount)}</p>
                <p className="text-slate-500">Requested by {confirmApproveModal.cashier_name || 'Cashier'}</p>
                {confirmApproveModal.reason && <p className="text-slate-600 italic">"{confirmApproveModal.reason}"</p>}
              </div>

              <div className="p-3 bg-slate-100 border border-slate-200 rounded-xl text-xs text-slate-800 space-y-1">
                <p className="font-bold">Items will be returned to stock:</p>
                <p className="text-slate-600">Approving this request will void the sale and restore the item quantities back into product inventory.</p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={closeApproveModal}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleApprove}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-slate-900 hover:bg-black text-white font-bold text-xs rounded-xl shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isProcessing ? 'Restoring Stock...' : 'Confirm & Restore Stock'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {confirmRejectModal && (
        <div className="bottom-sheet-overlay" onClick={closeRejectModal}>
          <div className="bottom-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="pt-3 pb-2">
              <div className="pull-indicator" />
            </div>
            <div className="px-4 pb-3 flex items-center justify-between border-b border-slate-100">
              <h4 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <XCircle className="w-4 h-4 text-red-500" />
                Reject Sale Delete Request
              </h4>
              <button onClick={closeRejectModal} disabled={isProcessing} className="p-2 text-slate-400 hover:text-slate-600 rounded-xl cursor-pointer disabled:opacity-50">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-1">
                <p className="font-bold text-slate-900">Sale {getSaleRefLabel(confirmRejectModal)} — {formatCurrency(confirmRejectModal.total_amount)}</p>
                <p className="text-slate-500">Requested by {confirmRejectModal.cashier_name || 'Cashier'}</p>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider mb-1.5">Rejection Reason (Optional)</label>
                <input
                  type="text"
                  placeholder="Reason for rejecting request..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  className="android-input w-full p-2.5 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  onClick={closeRejectModal}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleReject}
                  disabled={isProcessing}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white font-bold text-xs rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {isProcessing ? 'Rejecting...' : 'Reject Request'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

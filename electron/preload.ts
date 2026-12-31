import { contextBridge, ipcRenderer } from 'electron'

// Expose typed IPC bridge to the renderer process
const api = {
  testing: {
    status:()=>ipcRenderer.invoke('testing:status'),
    change:(action:'enable'|'reset'|'disable'|'clear_existing')=>ipcRenderer.invoke('testing:change',action),
    restart:()=>ipcRenderer.invoke('testing:restart'),
  },
  imports: {
    status: (id?:string) => ipcRenderer.invoke('imports:status',id),
    configure: (input:unknown) => ipcRenderer.invoke('imports:configure',input),
    upload: (type:string) => ipcRenderer.invoke('imports:upload',type),
    describe: (id:string,input?:unknown) => ipcRenderer.invoke('imports:describe',id,input),
    mapping: (id:string,input:unknown) => ipcRenderer.invoke('imports:mapping',id,input),
    validate: (id:string) => ipcRenderer.invoke('imports:validate',id),
    commit: (id:string,reviewToken:string,billsToken?:string) => ipcRenderer.invoke('imports:commit',id,reviewToken,billsToken),
    history: () => ipcRenderer.invoke('imports:history'),
    rollback: (id:string) => ipcRenderer.invoke('imports:rollback',id),
    cancel: (id:string) => ipcRenderer.invoke('imports:cancel',id),
    selectBills: () => ipcRenderer.invoke('imports:selectBills'),
    templates: (type:string) => ipcRenderer.invoke('imports:templates',type),
    saveTemplate: (id:string,name:string) => ipcRenderer.invoke('imports:saveTemplate',id,name),
    deleteTemplate: (id:string) => ipcRenderer.invoke('imports:deleteTemplate',id),
    export: (input:unknown) => ipcRenderer.invoke('imports:export',input),
  },
  keywords: {
    status: () => ipcRenderer.invoke('keywords:status'),
    configure: (input: unknown) => ipcRenderer.invoke('keywords:configure', input),
    snapshot: () => ipcRenderer.invoke('keywords:snapshot'),
    list: (options?: unknown) => ipcRenderer.invoke('keywords:list', options),
    save: (input: unknown) => ipcRenderer.invoke('keywords:save', input),
    remove: (id: string) => ipcRenderer.invoke('keywords:remove', id),
    review: (ids: string[], decision: string) => ipcRenderer.invoke('keywords:review', ids, decision),
  },
  management: {
    connect: (payload: unknown) => ipcRenderer.invoke('management:connect', payload),
    read: (resource: string) => ipcRenderer.invoke('management:read', resource),
    write: (resource: string, payload: unknown) => ipcRenderer.invoke('management:write', resource, payload),
    disconnect: () => ipcRenderer.invoke('management:disconnect'),
  },
  // Auth
  auth: {
    login:   (payload: unknown) => ipcRenderer.invoke('auth:login', payload),
    logout:  ()                 => ipcRenderer.invoke('auth:logout'),
    whoami:  ()                 => ipcRenderer.invoke('auth:whoami'),
    pinLogin:(payload: unknown) => ipcRenderer.invoke('auth:pinLogin', payload),
    loginOptions:(payload: unknown) => ipcRenderer.invoke('auth:loginOptions', payload),
    changePassword:             (payload: unknown) => ipcRenderer.invoke('auth:changePassword', payload),
    completeForcePasswordChange:(payload: unknown) => ipcRenderer.invoke('auth:completeForcePasswordChange', payload),
    forgotPassword:             (email: string)    => ipcRenderer.invoke('auth:forgotPassword', { email }),
    resetWithOtp:               (email: string, otp: string, newPassword: string) => ipcRenderer.invoke('auth:resetWithOtp', { email, otp, newPassword }),
    redeemSupportToken:         (token: string)    => ipcRenderer.invoke('auth:redeemSupportToken', { token }),
    endSupportSession:          ()                 => ipcRenderer.invoke('auth:endSupportSession'),
    // 2FA
    twoFa: {
      verifyLogin: (payload: unknown) => ipcRenderer.invoke('auth:2fa:verify', payload),
      setup:       (userId: string)   => ipcRenderer.invoke('auth:2fa:setup', { userId }),
      confirm:     (userId: string, otp: string) => ipcRenderer.invoke('auth:2fa:confirm', { userId, otp }),
      disable:     (userId: string, otp: string) => ipcRenderer.invoke('auth:2fa:disable', { userId, otp }),
      status:      (userId: string)   => ipcRenderer.invoke('auth:2fa:status', { userId }),
    },
  },

  // Products
  products: {
    list:       (filters?: unknown) => ipcRenderer.invoke('products:list', filters),
    barcodeOwner: (barcode: string) => ipcRenderer.invoke('products:barcodeOwner', barcode),
    generateBarcode: () => ipcRenderer.invoke('products:generateBarcode'),
    addBarcode: (payload: { product_id: string; barcode: string }) => ipcRenderer.invoke('products:addBarcode', payload),
    uomListAll: (productIds?: string[]) => ipcRenderer.invoke('products:uom:listAll', productIds),
    get:        (id: string)        => ipcRenderer.invoke('products:get', id),
    search:     (query: string, options?: { branch_id?: string }) => ipcRenderer.invoke('products:search', query, options),
    searchSku:  (sku: string, options?: { branch_id?: string }) => ipcRenderer.invoke('products:searchSku', sku, options),
    create:     (payload: unknown)  => ipcRenderer.invoke('products:create', payload),
    update:     (id: string, payload: unknown) => ipcRenderer.invoke('products:update', id, payload),
    delete:     (id: string)        => ipcRenderer.invoke('products:delete', id),
    selectAndUploadImage: ()        => ipcRenderer.invoke('products:selectAndUploadImage'),
    importExcel:          (options?: unknown) => ipcRenderer.invoke('products:importExcel', options),
    importPreview: {
      open: () => ipcRenderer.invoke('products:importPreview:open'),
      describe: (request: unknown) => ipcRenderer.invoke('products:importPreview:describe', request),
      review: (request: unknown) => ipcRenderer.invoke('products:importPreview:review', request),
      cancel: (sessionId: string) => ipcRenderer.invoke('products:importPreview:cancel', sessionId),
    },
    downloadTemplate:     ()        => ipcRenderer.invoke('products:downloadTemplate'),
    exportCsv:            ()        => ipcRenderer.invoke('products:exportCsv'),
    normalizeCatalog:     ()        => ipcRenderer.invoke('products:normalizeCatalog'),
    catalogAudit:         ()        => ipcRenderer.invoke('products:catalogAudit'),
    permanentDelete:      (id: string, reason: string) => ipcRenderer.invoke('products:permanentDelete', id, reason),
    attributes: {
      list:   (filters?: unknown) => ipcRenderer.invoke('products:attributes:list', filters),
      create: (payload: unknown)  => ipcRenderer.invoke('products:attributes:create', payload),
      update: (id: string, payload: unknown) => ipcRenderer.invoke('products:attributes:update', id, payload),
      delete: (id: string)        => ipcRenderer.invoke('products:attributes:delete', id),
    },
    variants: {
      list:         (productId: string, branchId?: string) => ipcRenderer.invoke('products:variants:list', productId, branchId),
      getByBarcode: (barcode: string, branchId?: string)   => ipcRenderer.invoke('products:variants:getByBarcode', barcode, branchId),
    },
  },

  // Invoices
  invoices: {
    appendItems:        (id: string, payload: unknown)            => ipcRenderer.invoke('invoices:appendItems', id, payload),
    list:               (filters?: unknown)                       => ipcRenderer.invoke('invoices:list', filters),
    get:                (id: string)                              => ipcRenderer.invoke('invoices:get', id),
    create:             (payload: unknown)                        => ipcRenderer.invoke('invoices:create', payload),
    update:             (id: string, payload: unknown)            => ipcRenderer.invoke('invoices:update', id, payload),
    cancel:             (id: string)                              => ipcRenderer.invoke('invoices:cancel', id),
    return:             (id: string, payload: unknown)            => ipcRenderer.invoke('invoices:return', id, payload),
    nextNumber:         (billType?: string)                       => ipcRenderer.invoke('invoices:nextNumber', billType),
    convert:            (id: string)                              => ipcRenderer.invoke('invoices:convert', id),
    approveCreditBill:  (id: string)                              => ipcRenderer.invoke('invoices:approveCreditBill', id),
    addCreditPayment:   (id: string, payload: unknown)            => ipcRenderer.invoke('invoices:addCreditPayment', id, payload),
    pendingApproval:    ()                                        => ipcRenderer.invoke('invoices:pendingApproval'),
    creditSummary:      (customerId: string)                      => ipcRenderer.invoke('invoices:creditSummary', customerId),
    applyEdit:          (id: string, payload: unknown)            => ipcRenderer.invoke('invoices:applyEdit', id, payload),
    downloadTemplate:   ()                                        => ipcRenderer.invoke('invoices:downloadTemplate'),
    importExcel:        (options?: unknown)                       => ipcRenderer.invoke('invoices:importExcel', options),
    exportExcel:        (filters?: unknown)                       => ipcRenderer.invoke('invoices:exportExcel', filters),
  },

  // POS cart "Hold" — pauses a cart-in-progress, separate from invoices
  // (see held_carts table comment in electron/database.ts)
  holds: {
    hubStatus: () => ipcRenderer.invoke('holds:hubStatus'),
    updateHubUrl: (url: string) => ipcRenderer.invoke('holds:updateHubUrl', url),
    acknowledgeRecall: (token: string) => ipcRenderer.invoke('holds:acknowledgeRecall', token),
    create: (payload: unknown) => ipcRenderer.invoke('holds:create', payload),
    list:   ()                 => ipcRenderer.invoke('holds:list'),
    recall: (id: string)       => ipcRenderer.invoke('holds:recall', id),
  },

  // Customers
  customers: {
    list:   (filters?: unknown) => ipcRenderer.invoke('customers:list', filters),
    get:    (id: string)        => ipcRenderer.invoke('customers:get', id),
    search: (query: string)     => ipcRenderer.invoke('customers:search', query),
    create: (payload: unknown)  => ipcRenderer.invoke('customers:create', payload),
    update: (id: string, payload: unknown) => ipcRenderer.invoke('customers:update', id, payload),
    delete: (id: string)        => ipcRenderer.invoke('customers:delete', id),
    installments: (id: string)  => ipcRenderer.invoke('customers:installments', id),
    history:      (id: string)  => ipcRenderer.invoke('customers:history', id),
    chitMemberships:    (id: string)  => ipcRenderer.invoke('customers:chitMemberships', id),
    findByPhoneOrNic:   (payload: unknown) => ipcRenderer.invoke('customers:findByPhoneOrNic', payload),
    importExcel:      ()        => ipcRenderer.invoke('customers:importExcel'),
    downloadTemplate: ()        => ipcRenderer.invoke('customers:downloadTemplate'),
  },

  // Agents (referral / sales commission)
  agents: {
    list:             (filters?: unknown) => ipcRenderer.invoke('agents:list', filters),
    get:              (id: string)        => ipcRenderer.invoke('agents:get', id),
    create:           (payload: unknown)  => ipcRenderer.invoke('agents:create', payload),
    update:           (id: string, payload: unknown) => ipcRenderer.invoke('agents:update', id, payload),
    delete:           (id: string)        => ipcRenderer.invoke('agents:delete', id),
    linkUser:         (agentId: string, userId: string | null) => ipcRenderer.invoke('agents:linkUser', agentId, userId),
    createUserForAgent: (agentId: string, payload: unknown) => ipcRenderer.invoke('agents:createUserForAgent', agentId, payload),
    approve:          (id: string)        => ipcRenderer.invoke('agents:approve', id),
    report:           (filters: unknown)  => ipcRenderer.invoke('agents:report', filters),
    reportAllSummary: (filters?: unknown) => ipcRenderer.invoke('agents:reportAllSummary', filters),
    importExcel:      ()                  => ipcRenderer.invoke('agents:importExcel'),
    downloadTemplate: ()                  => ipcRenderer.invoke('agents:downloadTemplate'),
  },

  // Staff/Agent positions lookup (Issue 19)
  positions: {
    list:   ()                   => ipcRenderer.invoke('positions:list'),
    create: (payload: { name: string }) => ipcRenderer.invoke('positions:create', payload),
  },

  regions: {
    list:   (filters?: unknown)               => ipcRenderer.invoke('regions:list', filters),
    create: (payload: unknown)                => ipcRenderer.invoke('regions:create', payload),
    update: (id: string, payload: unknown)    => ipcRenderer.invoke('regions:update', id, payload),
  },
  zones: {
    list:   (filters?: unknown)               => ipcRenderer.invoke('zones:list', filters),
    create: (payload: unknown)                => ipcRenderer.invoke('zones:create', payload),
    update: (id: string, payload: unknown)    => ipcRenderer.invoke('zones:update', id, payload),
  },

  // Chit Fund
  chits: {
    list:    (filters?: unknown) => ipcRenderer.invoke('chits:list', filters),
    get:     (id: string)        => ipcRenderer.invoke('chits:get', id),
    create:  (payload: unknown)  => ipcRenderer.invoke('chits:create', payload),
    update:  (id: string, payload: unknown) => ipcRenderer.invoke('chits:update', id, payload),
    getAssignment: (id: string)             => ipcRenderer.invoke('chits:assignment:get', id),
    setAssignment: (id: string, payload: unknown) => ipcRenderer.invoke('chits:assignment:set', id, payload),
    delete:  (id: string)                   => ipcRenderer.invoke('chits:delete', id),
    purgeCancelled: (id: string)             => ipcRenderer.invoke('chits:purgeCancelled', id),
    toggleActive: (id: string)              => ipcRenderer.invoke('chits:toggleActive', id),
    activate: (id: string, payload: unknown) => ipcRenderer.invoke('chits:activate', id, payload),
    reports: (filters?: unknown) => ipcRenderer.invoke('chits:reports', filters),
    reportsMembers:           (filters?: unknown) => ipcRenderer.invoke('chits:reports:members', filters),
    reportsContributions:     (filters?: unknown) => ipcRenderer.invoke('chits:reports:contributions', filters),
    reportsWinners:           (filters?: unknown) => ipcRenderer.invoke('chits:reports:winners', filters),
    reportsBranchPerformance: () => ipcRenderer.invoke('chits:reports:branchPerformance'),
    reportsMemberPayments:    (filters?: unknown) => ipcRenderer.invoke('chits:reports:memberPayments', filters),
    reportsOutstanding:       (filters?: unknown) => ipcRenderer.invoke('chits:reports:outstanding', filters),
    reportsCycleCollection:   (filters?: unknown) => ipcRenderer.invoke('chits:reports:cycleCollection', filters),
    reportsFinancialOverview: (filters?: unknown) => ipcRenderer.invoke('chits:reports:financialOverview', filters),
    customersList: (filters?: unknown) => ipcRenderer.invoke('chits:customers:list', filters),
    viability: {
      calculate: (payload: unknown) => ipcRenderer.invoke('chits:viability:calculate', payload),
    },
    schemes: {
      financials: (schemeId: string) => ipcRenderer.invoke('chits:schemes:financials', schemeId),
    },
    templates: {
      list:   (filters?: unknown) => ipcRenderer.invoke('chits:templates:list', filters),
      create: (payload: unknown)  => ipcRenderer.invoke('chits:templates:create', payload),
      update: (id: string, payload: unknown) => ipcRenderer.invoke('chits:templates:update', id, payload),
    },
    members: {
      add:                (schemeId: string, payload: unknown) => ipcRenderer.invoke('chits:members:add', schemeId, payload),
      list:               (schemeId: string)                   => ipcRenderer.invoke('chits:members:list', schemeId),
      downloadTemplate:   ()                                   => ipcRenderer.invoke('chits:members:downloadTemplate'),
      importExcel:        (schemeId: string)                   => ipcRenderer.invoke('chits:members:importExcel', schemeId),
      earlyRedeem:        (memberId: string, payload: unknown) => ipcRenderer.invoke('chits:members:earlyRedeem', memberId, payload),
      contributionHistory: (memberId: string)                  => ipcRenderer.invoke('chits:members:contributionHistory', memberId),
      contributionStatement: (memberId: string)                => ipcRenderer.invoke('chits:members:contributionStatement', memberId),
      registerHistorical: (schemeId: string, payload: unknown) => ipcRenderer.invoke('chits:members:registerHistorical', schemeId, payload),
      recordRedemption:   (memberId: string, payload: unknown) => ipcRenderer.invoke('chits:members:recordRedemption', memberId, payload),
      creditPrizeToWallet: (memberId: string, note?: string) => ipcRenderer.invoke('chits:members:creditPrizeToWallet', memberId, note),
      reverseRedemption:  (memberId: string, reason: string)   => ipcRenderer.invoke('chits:members:reverseRedemption', memberId, reason),
      extendClaim:        (memberId: string, newDueDate: string, reason: string) => ipcRenderer.invoke('chits:members:extendClaim', memberId, newDueDate, reason),
      transfer:           (memberId: string, newCustomerId: string, reason: string) => ipcRenderer.invoke('chits:members:transfer', memberId, newCustomerId, reason),
    },
    draws: {
      eligible: (schemeId: string, cycleNo: number) => ipcRenderer.invoke('chits:draws:eligible', schemeId, cycleNo),
      conduct:  (schemeId: string, cycleNo: number, options?: unknown) => ipcRenderer.invoke('chits:draws:conduct', schemeId, cycleNo, options),
      list:     (schemeId: string) => ipcRenderer.invoke('chits:draws:list', schemeId),
    },
    cycles: {
      paymentProgress: (schemeId: string, cycleNo?: number) => ipcRenderer.invoke('chits:cycles:paymentProgress', schemeId, cycleNo),
    },
    reminders: {
      preview: (memberId: string, cycleNo?: number) => ipcRenderer.invoke('chits:reminders:preview', memberId, cycleNo),
      send:    (memberId: string, cycleNo?: number, force?: boolean) => ipcRenderer.invoke('chits:reminders:send', memberId, cycleNo, force),
      list:    (filters?: unknown) => ipcRenderer.invoke('chits:reminders:list', filters),
    },
    contributions: {
      quote:            (memberId: string, cycleNo: number, paidAt?: string) => ipcRenderer.invoke('chits:contributions:quote', memberId, cycleNo, paidAt),
      record:           (memberId: string, payload: unknown) => ipcRenderer.invoke('chits:contributions:record', memberId, payload),
      verify:            (id: string, action: 'approve' | 'reject', notes?: string) => ipcRenderer.invoke('chits:contributions:verify', id, action, notes),
      pendingTransfers: (filters?: unknown) => ipcRenderer.invoke('chits:contributions:pendingTransfers', filters),
    },
    // Cash the mobile-app agents collected, waiting for the branch to receive it and approve in bulk.
    appCollections: {
      pending: (filters?: { agent_id?: string }) => ipcRenderer.invoke('chits:appCollections:pending', filters),
      list:    (filters?: { agent_id?: string; status?: string; limit?: number }) => ipcRenderer.invoke('chits:appCollections:list', filters),
      settle:  (payload: { agent_id: string; approve_ids?: string[]; reject?: Array<{ id: string; reason: string }>; received_amount?: number; notes?: string }) => ipcRenderer.invoke('chits:appCollections:settle', payload),
    },
    agents: {
      report: (filters?: unknown) => ipcRenderer.invoke('chits:agents:report', filters),
      detail: (agentId: string)   => ipcRenderer.invoke('chits:agents:detail', agentId),
    },
    remittances: {
      record: (payload: unknown)   => ipcRenderer.invoke('chits:remittances:record', payload),
      list:   (filters?: unknown)  => ipcRenderer.invoke('chits:remittances:list', filters),
    },
    withdrawals: {
      request: (memberId: string, reason: string) => ipcRenderer.invoke('chits:withdrawals:request', memberId, reason),
      approve: (id: string, refundAmount: number, reviewReason: string) => ipcRenderer.invoke('chits:withdrawals:approve', id, refundAmount, reviewReason),
      reject:  (id: string, reviewReason: string)  => ipcRenderer.invoke('chits:withdrawals:reject', id, reviewReason),
      list:    (filters?: unknown)                 => ipcRenderer.invoke('chits:withdrawals:list', filters),
    },
    claims: {
      delayed: (filters?: unknown) => ipcRenderer.invoke('chits:claims:delayed', filters),
    },
    transfers: {
      list: (filters?: unknown) => ipcRenderer.invoke('chits:transfers:list', filters),
    },
    wallet: {
      list:   (filters?: unknown)                       => ipcRenderer.invoke('chits:wallet:list', filters),
      usage:  (filters?: unknown)                       => ipcRenderer.invoke('chits:wallet:usage', filters),
      detail: (customerId: string)                      => ipcRenderer.invoke('chits:wallet:detail', customerId),
      debit:  (customerId: string, amount: number, notes: string) => ipcRenderer.invoke('chits:wallet:debit', customerId, amount, notes),
    },
    branches: {
      invite:        (schemeId: string, targetBranchId: string, notes?: string) => ipcRenderer.invoke('chits:branches:invite', schemeId, targetBranchId, notes),
      respond:       (collaborationId: string, action: 'approve' | 'reject', notes?: string) => ipcRenderer.invoke('chits:branches:respond', collaborationId, action, notes),
      remove:        (collaborationId: string) => ipcRenderer.invoke('chits:branches:remove', collaborationId),
      pendingInvites: () => ipcRenderer.invoke('chits:branches:pendingInvites'),
    },
    dashboard: () => ipcRenderer.invoke('chits:dashboard'),
  },

  // Enterprise Commission Engine
  commissions: {
    rules: {
      list:    (filters?: unknown) => ipcRenderer.invoke('commissions:rules:list', filters),
      create:  (payload: unknown)  => ipcRenderer.invoke('commissions:rules:create', payload),
      update:  (id: string, payload: unknown) => ipcRenderer.invoke('commissions:rules:update', id, payload),
      delete:  (id: string)        => ipcRenderer.invoke('commissions:rules:delete', id),
      history: (ruleId: string)    => ipcRenderer.invoke('commissions:rules:history', ruleId),
    },
    ledger: {
      list:     (filters?: unknown) => ipcRenderer.invoke('commissions:ledger:list', filters),
      approve:  (id: string, remarks?: string) => ipcRenderer.invoke('commissions:ledger:approve', id, remarks),
      reject:   (id: string, remarks: string)  => ipcRenderer.invoke('commissions:ledger:reject', id, remarks),
      cancel:   (id: string, remarks?: string) => ipcRenderer.invoke('commissions:ledger:cancel', id, remarks),
      markPaid: (ids: string[])     => ipcRenderer.invoke('commissions:ledger:markPaid', ids),
    },
    approvalLogs: {
      list: (commissionId: string) => ipcRenderer.invoke('commissions:approvalLogs:list', commissionId),
    },
    statement: {
      generate: (agentId: string, filters?: unknown) => ipcRenderer.invoke('commissions:statement:generate', agentId, filters),
    },
    payouts: {
      create: (payload: unknown)   => ipcRenderer.invoke('commissions:payouts:create', payload),
      list:   (filters?: unknown)  => ipcRenderer.invoke('commissions:payouts:list', filters),
    },
  },

  // Edit requests — manager-requested, admin-approved corrections to
  // already-completed invoices / stock records
  editRequests: {
    create:        (payload: unknown)                     => ipcRenderer.invoke('editRequests:create', payload),
    list:          (filters?: unknown)                    => ipcRenderer.invoke('editRequests:list', filters),
    review:        (id: string, action: 'approve' | 'reject', notes?: string) => ipcRenderer.invoke('editRequests:review', id, action, notes),
    checkUnlocked: (targetTable: string, targetRecordId: string) => ipcRenderer.invoke('editRequests:checkUnlocked', targetTable, targetRecordId),
  },

  // Stocks
  stocks: {
    list:         (branchId?: string)  => ipcRenderer.invoke('stocks:list', branchId),
    get:          (productId: string, branchId?: string)  => ipcRenderer.invoke('stocks:get', productId, branchId),
    transfer:     (payload: unknown)   => ipcRenderer.invoke('stocks:transfer', payload),
    adjustCorrection: (payload: unknown) => ipcRenderer.invoke('stocks:adjustCorrection', payload),
    listTransfers:(filters?: unknown)  => ipcRenderer.invoke('stocks:listTransfers', filters),
    getTransfer:  (id: string)         => ipcRenderer.invoke('stocks:getTransfer', id),
    logTransferPrint:(id: string, payload?: unknown) => ipcRenderer.invoke('stocks:logTransferPrint', id, payload),
    reportMismatch:(id: string, payload?: unknown) => ipcRenderer.invoke('stocks:reportMismatch', id, payload),
    lowStock:     (branchId?: string)  => ipcRenderer.invoke('stocks:lowStock', branchId),
    adjust:       (payload: unknown)   => ipcRenderer.invoke('stocks:adjust', payload),
    movements:    (filters?: unknown)  => ipcRenderer.invoke('stocks:movements', filters),
    availability:  (productId: string)  => ipcRenderer.invoke('stocks:availability', productId),
    updateTransfer:(id: string, status: string, payload?: unknown) => ipcRenderer.invoke('stocks:updateTransfer', id, status, payload),
    transferHistory:(transferId: string) => ipcRenderer.invoke('stocks:transferHistory', transferId),
    trackTransfer:(query: string) => ipcRenderer.invoke('stocks:trackTransfer', query),
    branchSummary: ()                   => ipcRenderer.invoke('stocks:branchSummary'),
    branchDetail:  (branchId: string)   => ipcRenderer.invoke('stocks:branchDetail', branchId),
  },

  // Branch Transfers
  branchTransfers: {
    create:         (payload: unknown) => ipcRenderer.invoke('branchTransfers:create', payload),
    list:           (filters?: unknown) => ipcRenderer.invoke('branchTransfers:list', filters),
    getById:        (id: string) => ipcRenderer.invoke('branchTransfers:getById', id),
    updateStatus:   (id: string, status: string, payload?: unknown) => ipcRenderer.invoke('branchTransfers:updateStatus', id, status, payload),
    receive:        (id: string, payload: unknown) => ipcRenderer.invoke('branchTransfers:receive', id, payload),
    reportMismatch: (id: string, payload: unknown) => ipcRenderer.invoke('branchTransfers:reportMismatch', id, payload),
    resolveMismatch: (id: string, payload: unknown) => ipcRenderer.invoke('branchTransfers:resolveMismatch', id, payload),
    logPrint:       (id: string) => ipcRenderer.invoke('branchTransfers:logPrint', id),
  },

  // Mobile app admin (Super Admin only; enforced again in the main process)
  smsGateway: {
    getSettings:   () => ipcRenderer.invoke('smsGateway:getSettings'),
    saveSettings:  (input: unknown) => ipcRenderer.invoke('smsGateway:saveSettings', input),
    test:          (phone: string) => ipcRenderer.invoke('smsGateway:test', phone),
    balance:       () => ipcRenderer.invoke('smsGateway:balance'),
    templates:     () => ipcRenderer.invoke('smsGateway:templates'),
    saveTemplate:  (key: string, input: unknown) => ipcRenderer.invoke('smsGateway:saveTemplate', key, input),
    estimate:      (texts: unknown) => ipcRenderer.invoke('smsGateway:estimate', texts),
    log:           (filters?: unknown) => ipcRenderer.invoke('smsGateway:log', filters),
    suppressions:  () => ipcRenderer.invoke('smsGateway:suppressions'),
    addSuppression:    (input: unknown) => ipcRenderer.invoke('smsGateway:addSuppression', input),
    removeSuppression: (id: string) => ipcRenderer.invoke('smsGateway:removeSuppression', id),
    broadcast:     (input: unknown) => ipcRenderer.invoke('smsGateway:broadcast', input),
    resendDeliveryCode: (orderId: string) => ipcRenderer.invoke('smsGateway:resendDeliveryCode', orderId),
    verifyDeliveryCode: (orderId: string, code: string) => ipcRenderer.invoke('smsGateway:verifyDeliveryCode', orderId, code),
  },
  appAccess: {
    list:        (filters?: unknown) => ipcRenderer.invoke('appAccess:list', filters),
    invite:      (targets: unknown) => ipcRenderer.invoke('appAccess:invite', targets),
    openChat:    (dispatchId: string) => ipcRenderer.invoke('appAccess:openChat', dispatchId),
    discardChat: (dispatchId: string) => ipcRenderer.invoke('appAccess:discardChat', dispatchId),
    setStatus:   (userId: string, status: 'active' | 'disabled') => ipcRenderer.invoke('appAccess:setStatus', userId, status),
    memberNicStatus: (customerId: string) => ipcRenderer.invoke('appAccess:memberNicStatus', customerId),
    setMemberNic: (customerId: string, nic: string) => ipcRenderer.invoke('appAccess:setMemberNic', customerId, nic),
    resetRequests: (filters?: unknown) => ipcRenderer.invoke('appAccess:resetRequests', filters),
    resendTempPassword: (requestId: string) => ipcRenderer.invoke('appAccess:resendTempPassword', requestId),
    staffImportPick:    () => ipcRenderer.invoke('staffImport:pick'),
    staffImportCommit:  (batchId: string) => ipcRenderer.invoke('staffImport:commit', batchId),
    staffImportDiscard: () => ipcRenderer.invoke('staffImport:discard'),
    addOfficeStaff:     (input: unknown) => ipcRenderer.invoke('staffImport:addOffice', input),
    sendStaffLogins:    (input: { agent_ids: string[]; resend?: boolean }) => ipcRenderer.invoke('staffImport:sendLogins', input),
    staffEditGet:       (agentId: string) => ipcRenderer.invoke('staffEdit:get', agentId),
    staffEditSave:      (input: unknown) => ipcRenderer.invoke('staffEdit:save', input),
    featuresGet:     (userId?: string) => ipcRenderer.invoke('appAccess:features:get', userId),
    featuresSetRole: (input: { role: string; feature: string; enabled: boolean }) => ipcRenderer.invoke('appAccess:features:setRole', input),
    featuresSetUser: (input: { user_id: string; feature: string; restricted: boolean }) => ipcRenderer.invoke('appAccess:features:setUser', input),
  },
  fieldVisits: {
    get:    (input: unknown) => ipcRenderer.invoke('fieldVisits:get', input),
    export: (input: unknown) => ipcRenderer.invoke('fieldVisits:export', input),
  },
  winners: {
    list:     (input: unknown) => ipcRenderer.invoke('winners:list', input),
    announce: (input: unknown) => ipcRenderer.invoke('winners:announce', input),
    approve:  (input: unknown) => ipcRenderer.invoke('winners:approve', input),
  },
  cashHandovers: {
    get:     (input: unknown) => ipcRenderer.invoke('cashHandovers:get', input),
    options: () => ipcRenderer.invoke('cashHandovers:options'),
    export:  (input: unknown) => ipcRenderer.invoke('cashHandovers:export', input),
  },
  staffReport: {
    get:    (input: unknown) => ipcRenderer.invoke('staffReport:get', input),
    export: (input: unknown) => ipcRenderer.invoke('staffReport:export', input),
    registrations: (input: unknown) => ipcRenderer.invoke('staffReport:registrations', input),
  },
  walletAdmin: {
    reviews:      (status?: 'open' | 'all') => ipcRenderer.invoke('wallet:reviews:list', status),
    resolve:      (id: string, input: unknown) => ipcRenderer.invoke('wallet:reviews:resolve', id, input),
    settingsGet:  () => ipcRenderer.invoke('wallet:settings:get'),
    settingsSave: (input: { online_only: boolean }) => ipcRenderer.invoke('wallet:settings:save', input),
  },
  appRequests: {
    joinList:    (filters?: unknown) => ipcRenderer.invoke('joinRequests:list', filters),
    joinPhoto:   (id: string, side: 'front' | 'back') => ipcRenderer.invoke('joinRequests:photo', id, side),
    joinDecide:  (id: string, decision: 'approve' | 'reject', reason?: string) => ipcRenderer.invoke('joinRequests:decide', id, decision, reason),
    registrations:     (customerId: string) => ipcRenderer.invoke('customerRegistrations:get', customerId),
    registrationPhoto: (registrationId: string, side: 'front' | 'back') => ipcRenderer.invoke('customerRegistrations:photo', registrationId, side),
    slipList:    (filters?: unknown) => ipcRenderer.invoke('paymentSlips:list', filters),
    slipImage:   (id: string) => ipcRenderer.invoke('paymentSlips:image', id),
    slipDecide:  (id: string, decision: 'verify' | 'reject', reason?: string) => ipcRenderer.invoke('paymentSlips:decide', id, decision, reason),
  },
  salesTeam: {
    assignments: () => ipcRenderer.invoke('salesTeam:assignments'),
    assign:      (input: unknown) => ipcRenderer.invoke('salesTeam:assign', input),
    unassign:    (staffId: string) => ipcRenderer.invoke('salesTeam:unassign', staffId),
    overview:    (period?: string) => ipcRenderer.invoke('salesTeam:overview', period),
    targets:     (staffId: string) => ipcRenderer.invoke('salesTeam:targets', staffId),
    setTarget:   (input: unknown) => ipcRenderer.invoke('salesTeam:setTarget', input),
    collections: (params: { week?: string; month?: string }) => ipcRenderer.invoke('salesTeam:collections', params),
    activity:    (params: { staff_id: string; from: string; to: string }) => ipcRenderer.invoke('salesTeam:activity', params),
  },
  productReviews: {
    list:      (filters?: unknown) => ipcRenderer.invoke('productReviews:list', filters),
    setHidden: (id: string, hidden: boolean, reason?: string) => ipcRenderer.invoke('productReviews:setHidden', id, hidden, reason),
  },
  appVersions: {
    list:    () => ipcRenderer.invoke('appVersions:list'),
    save:    (payload: unknown) => ipcRenderer.invoke('appVersions:save', payload),
    hashApk: (channel: 'test') => ipcRenderer.invoke('appVersions:hashApk', channel),
  },
  onlineStore: {
    bannersList:   () => ipcRenderer.invoke('onlineStore:banners:list'),
    bannerSave:    (payload: unknown) => ipcRenderer.invoke('onlineStore:banners:save', payload),
    bannerDelete:  (id: string) => ipcRenderer.invoke('onlineStore:banners:delete', id),
    bannerSetActive: (id: string, active: boolean) => ipcRenderer.invoke('onlineStore:banners:setActive', id, active),
    bannersReorder:  (ids: string[]) => ipcRenderer.invoke('onlineStore:banners:reorder', ids),
    bannerStats:     (range?: { from?: string; to?: string }) => ipcRenderer.invoke('onlineStore:banners:stats', range),
    categoriesList:  () => ipcRenderer.invoke('onlineStore:categories:list'),
    homeLayoutGet:   () => ipcRenderer.invoke('onlineStore:homeLayout:get'),
    homeLayoutSave:  (sections: unknown) => ipcRenderer.invoke('onlineStore:homeLayout:save', sections),
    setFeatured:     (ids: string[], featured: boolean) => ipcRenderer.invoke('onlineStore:products:setFeatured', ids, featured),
    flashDealsList:  () => ipcRenderer.invoke('onlineStore:flashDeals:list'),
    productsList:  (filters?: unknown) => ipcRenderer.invoke('onlineStore:products:list', filters),
    setOnline:     (ids: string[], online: boolean) => ipcRenderer.invoke('onlineStore:products:setOnline', ids, online),
    deliveryList: () => ipcRenderer.invoke('onlineStore:delivery:list'),
    deliverySave: (branchId: string, payload: unknown) => ipcRenderer.invoke('onlineStore:delivery:save', branchId, payload),
    settingsGet:   () => ipcRenderer.invoke('onlineStore:settings:get'),
    settingsSave:  (payload: unknown) => ipcRenderer.invoke('onlineStore:settings:save', payload),
  },

  stockCounts: {
    list:       () => ipcRenderer.invoke('stockCounts:list'),
    create:     (payload: unknown) => ipcRenderer.invoke('stockCounts:create', payload),
    get:        (id: string) => ipcRenderer.invoke('stockCounts:get', id),
    updateItem: (sessionId: string, itemId: string, countedQty: number) => ipcRenderer.invoke('stockCounts:updateItem', sessionId, itemId, countedQty),
    finalize:   (id: string) => ipcRenderer.invoke('stockCounts:finalize', id),
    cancel:     (id: string) => ipcRenderer.invoke('stockCounts:cancel', id),
    exportCsv:  (sessionId: string) => ipcRenderer.invoke('stockCounts:exportCsv', sessionId),
    importCsv:  (sessionId: string) => ipcRenderer.invoke('stockCounts:importCsv', sessionId),
  },

  orders: {
    list:         (filters?: unknown) => ipcRenderer.invoke('orders:list', filters),
    get:          (id: string) => ipcRenderer.invoke('orders:get', id),
    exportPdf:    (id: string) => ipcRenderer.invoke('orders:exportPdf', id),
    create:       (payload: unknown) => ipcRenderer.invoke('orders:create', payload),
    updateStatus: (id: string, status: string, payload?: unknown) => ipcRenderer.invoke('orders:updateStatus', id, status, payload),
    bulkUpdateStatus: (ids: string[], action: 'confirm' | 'dispatch', options?: unknown) => ipcRenderer.invoke('orders:bulkUpdateStatus', ids, action, options),
    cancel: (id: string, reason: string, options?: unknown) => ipcRenderer.invoke('orders:cancel', id, reason, options),
    agentsForOrder: (orderId: string) => ipcRenderer.invoke('orders:agentsForOrder', orderId),
    assignAgent:    (orderId: string, agentId: string | null) => ipcRenderer.invoke('orders:assignAgent', orderId, agentId),
    convertToInvoice: (orderId: string, input?: unknown) => ipcRenderer.invoke('orders:convertToInvoice', orderId, input),
  },

  // Analytics
  analytics: {
    supermarketOverview: () => ipcRenderer.invoke('analytics:supermarketOverview'),
    salesSummary:      (filters: unknown) => ipcRenderer.invoke('analytics:salesSummary', filters),
    topProducts:       (filters: unknown) => ipcRenderer.invoke('analytics:topProducts', filters),
    branchPerformance: (filters: unknown) => ipcRenderer.invoke('analytics:branchPerformance', filters),
    revenue:           (filters: unknown) => ipcRenderer.invoke('analytics:revenue', filters),
    profitSummary:     (filters: unknown) => ipcRenderer.invoke('analytics:profitSummary', filters),
    dailyReport:       (date: string)     => ipcRenderer.invoke('analytics:dailyReport', date),
  },

  // Admin
  admin: {
    branches:    {
      list: () => ipcRenderer.invoke('admin:branches:list'),
      findByCode: (code: string) => ipcRenderer.invoke('admin:branches:findByCode', code),
      create: (p: unknown) => ipcRenderer.invoke('admin:branches:create', p),
      update: (id: string, p: unknown) => ipcRenderer.invoke('admin:branches:update', id, p),
      delete: (id: string) => ipcRenderer.invoke('admin:branches:delete', id),
      resendManagerCredentials: (branchId: string) => ipcRenderer.invoke('admin:branches:resendManagerCredentials', branchId),
      getShareCredentials: (branchId: string) => ipcRenderer.invoke('admin:branches:getShareCredentials', branchId),
      resetAndGetCredentials: (branchId: string) => ipcRenderer.invoke('admin:branches:resetAndGetCredentials', branchId),
      getPendingStocks: () => ipcRenderer.invoke('admin:branches:pendingStocks:list'),
      applyPendingStocks: (branchName: string, targetBranchId: string) => ipcRenderer.invoke('admin:branches:pendingStocks:apply', branchName, targetBranchId),
      dismissPendingStocks: (branchName: string) => ipcRenderer.invoke('admin:branches:pendingStocks:dismiss', branchName),
    },
    users:       { list: () => ipcRenderer.invoke('admin:users:list'), create: (p: unknown) => ipcRenderer.invoke('admin:users:create', p), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:users:update', id, p), delete: (id: string) => ipcRenderer.invoke('admin:users:delete', id), hardDelete: (id: string) => ipcRenderer.invoke('admin:users:hardDelete', id), toggleActive: (id: string, active: boolean) => ipcRenderer.invoke('admin:users:toggleActive', id, active), resetPassword: (id: string, newPassword: string) => ipcRenderer.invoke('admin:users:resetPassword', id, newPassword), forcePasswordChange: (id: string, force: boolean) => ipcRenderer.invoke('admin:users:forcePasswordChange', id, force), importExcel: () => ipcRenderer.invoke('admin:users:importExcel'), downloadTemplate: () => ipcRenderer.invoke('admin:users:downloadTemplate'), getAgentInfo: (userId: string) => ipcRenderer.invoke('admin:users:getAgentInfo', userId), auditUnlinkedUsers: () => ipcRenderer.invoke('agents:auditUnlinkedUsers') },
    roles:       { list: () => ipcRenderer.invoke('admin:roles:list'), create: (p: unknown) => ipcRenderer.invoke('admin:roles:create', p), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:roles:update', id, p), delete: (id: string) => ipcRenderer.invoke('admin:roles:delete', id) },
    suppliers:   { list: () => ipcRenderer.invoke('admin:suppliers:list'), payments: (id: string, options?: {cursor?:string}) => ipcRenderer.invoke('admin:suppliers:payments', id, options), payDue: (id: string, p: unknown) => ipcRenderer.invoke('admin:suppliers:payDue', id, p), create: (p: unknown) => ipcRenderer.invoke('admin:suppliers:create', p), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:suppliers:update', id, p), delete: (id: string) => ipcRenderer.invoke('admin:suppliers:delete', id), restore: (id: string) => ipcRenderer.invoke('admin:suppliers:restore', id) },
    categories:  { list: () => ipcRenderer.invoke('admin:categories:list'), create: (p: unknown) => ipcRenderer.invoke('admin:categories:create', p), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:categories:update', id, p), delete: (id: string) => ipcRenderer.invoke('admin:categories:delete', id) },
    auditLogs:   { list: (filters?: unknown) => ipcRenderer.invoke('admin:auditLogs:list', filters) },
    deliveries:  { list: (filters?: unknown) => ipcRenderer.invoke('admin:deliveries:list', filters), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:deliveries:update', id, p) },
    installments:{
      list:             (filters?: unknown)                            => ipcRenderer.invoke('admin:installments:list', filters),
      get:              (id: string)                                   => ipcRenderer.invoke('admin:installments:get', id),
      plans:            ()                                             => ipcRenderer.invoke('admin:installments:plans'),
      savePlan:         (p: unknown)                                   => ipcRenderer.invoke('admin:installments:savePlan', p),
      calculate:        (p: unknown)                                   => ipcRenderer.invoke('admin:installments:calculate', p),
      createSale:       (p: unknown)                                   => ipcRenderer.invoke('admin:installments:createSale', p),
      recordPayment:    (id: string, p: unknown)                       => ipcRenderer.invoke('admin:installments:recordPayment', id, p),
      verifyPayment:    (id: string, action: string, notes?: string)   => ipcRenderer.invoke('admin:installments:verifyPayment', id, action, notes),
      reports:          (filters?: unknown)                            => ipcRenderer.invoke('admin:installments:reports', filters),
      pendingTransfers: (filters?: unknown)                            => ipcRenderer.invoke('admin:installments:pendingTransfers', filters),
      applyPenalties:   ()                                             => ipcRenderer.invoke('admin:installments:applyPenalties'),
    },
    productUom:  { list: (productId: string) => ipcRenderer.invoke('admin:productUom:list', productId), save: (productId: string, uoms: unknown) => ipcRenderer.invoke('admin:productUom:save', productId, uoms) },
    expenseCategories: { list: () => ipcRenderer.invoke('admin:expenseCategories:list'), create: (p: unknown) => ipcRenderer.invoke('admin:expenseCategories:create', p), delete: (id: string) => ipcRenderer.invoke('admin:expenseCategories:delete', id) },
    expenses:    { list: (filters?: unknown) => ipcRenderer.invoke('admin:expenses:list', filters), create: (p: unknown) => ipcRenderer.invoke('admin:expenses:create', p), update: (id: string, p: unknown) => ipcRenderer.invoke('admin:expenses:update', id, p), delete: (id: string) => ipcRenderer.invoke('admin:expenses:delete', id) },
    clearAllData:      (password: string) => ipcRenderer.invoke('admin:clearAllData', password),
    checkDeletedCompany: () => ipcRenderer.invoke('admin:checkDeletedCompany'),
    forceReset:        () => ipcRenderer.invoke('admin:forceReset'),
    isSetupRequired:   () => ipcRenderer.invoke('admin:isSetupRequired'),
    seedLocalDefaults: () => ipcRenderer.invoke('admin:seedLocalDefaults'),
  },

  // Sync
  sync: {
    status:   () => ipcRenderer.invoke('sync:status'),
    trigger:  () => ipcRenderer.invoke('sync:trigger'),
    queueCount: () => ipcRenderer.invoke('sync:queueCount'),
    queue:    () => ipcRenderer.invoke('sync:queue'),
    quarantine: () => ipcRenderer.invoke('sync:quarantine'),
    diagnose:    () => ipcRenderer.invoke('sync:diagnose'),
    resetFailed:  () => ipcRenderer.invoke('sync:resetFailed'),
    discardItem:  (id: string) => ipcRenderer.invoke('sync:discardItem', id),
    fixInvoices:  () => ipcRenderer.invoke('sync:fixInvoices'),
    fixOrphanedParents: () => ipcRenderer.invoke('sync:fixOrphanedParents'),
    getPendingDeletions: () => ipcRenderer.invoke('sync:getPendingDeletions'),
    dismissPendingDeletion: (id: string) => ipcRenderer.invoke('sync:dismissPendingDeletion', id),
    refreshWithDeletions: () => ipcRenderer.invoke('sync:refresh'),
    onPendingDeletions: (cb: (data: unknown) => void) => {
      const listener = (_e: unknown, data: unknown) => cb(data)
      ipcRenderer.on('sync:pendingDeletions', listener)
      return () => { ipcRenderer.removeListener('sync:pendingDeletions', listener) }
    },
    onPendingDeletionsUpdated: (cb: () => void) => {
      const listener = () => cb()
      ipcRenderer.on('sync:pendingDeletionsUpdated', listener)
      return () => { ipcRenderer.removeListener('sync:pendingDeletionsUpdated', listener) }
    },
  },

  // Printer
  printer: {
    printReceipt: (payload: unknown) => ipcRenderer.invoke('printer:printReceipt', payload),
    printInvoice: (payload: unknown) => ipcRenderer.invoke('printer:printInvoice', payload),
    renderInvoiceHtml: (payload: unknown, draftLayout?: unknown) => ipcRenderer.invoke('printer:renderInvoiceHtml', payload, draftLayout),
    exportInvoicePdf: (payload: unknown) => ipcRenderer.invoke('printer:exportInvoicePdf', payload),
    printTransfer:(payload: unknown) => ipcRenderer.invoke('printer:printTransfer', payload),
    printCoupon:  (payload: unknown) => ipcRenderer.invoke('printer:printCoupon', payload),
    printSmartBuyVouchers: (couponIds: string[]) => ipcRenderer.invoke('printer:printSmartBuyVouchers', couponIds),
    printDeliveryNote:     (payload: unknown) => ipcRenderer.invoke('printer:printDeliveryNote', payload),
    exportDeliveryNotePdf: (payload: unknown) => ipcRenderer.invoke('printer:exportDeliveryNotePdf', payload),
    printCalibrationSheet: () => ipcRenderer.invoke('printer:printCalibrationSheet'),
    sendEscPos:     (payload: unknown) => ipcRenderer.invoke('printer:sendEscPos', payload),
    sendEscPosTest: () => ipcRenderer.invoke('printer:sendEscPosTest'),
    emailInvoice: (payload: unknown) => ipcRenderer.invoke('printer:emailInvoice', payload),
    test:         ()                 => ipcRenderer.invoke('printer:test'),
    listDevices:  ()                 => ipcRenderer.invoke('printer:listDevices'),
    listSystemPrinters: ()            => ipcRenderer.invoke('printer:listSystemPrinters'),
    listPrinterConfigs:  (branchId?: string) => ipcRenderer.invoke('printer:listPrinterConfigs', branchId),
    savePrinterConfig:   (payload: unknown)  => ipcRenderer.invoke('printer:savePrinterConfig', payload),
    deletePrinterConfig: (id: string)        => ipcRenderer.invoke('printer:deletePrinterConfig', id),
    testPrinterConfig:   (id: string)        => ipcRenderer.invoke('printer:testPrinterConfig', id),
    printKitchenTicket:  (payload: unknown)  => ipcRenderer.invoke('printer:printKitchenTicket', payload),
    printLabel:          (payload: unknown)  => ipcRenderer.invoke('printer:printLabel', payload),
  },

  // Purchase Orders
  purchases: {
    inventoryReport: (filters?:unknown) => ipcRenderer.invoke('purchases:inventoryReport',filters),
    returnContext: (id:string) => ipcRenderer.invoke('purchases:returnContext',id),
    returnStock: (payload:unknown) => ipcRenderer.invoke('purchases:returnStock',payload),
    pricingContext: (productId:string) => ipcRenderer.invoke('purchases:pricingContext',productId),
    setPricing: (payload:unknown) => ipcRenderer.invoke('purchases:setPricing',payload),
    adjustBatchPrice: (payload:unknown) => ipcRenderer.invoke('purchases:adjustBatchPrice',payload),
    supplierLowStock: (supplierId: string, branchId?: string) => ipcRenderer.invoke('purchases:supplierLowStock', supplierId, branchId),
    reorderPlan: (supplierId: string, options?: { branch_id?: string; exclude_purchase_id?: string }) => ipcRenderer.invoke('purchases:reorderPlan', supplierId, options),
    saveQuotation: (payload: unknown) => ipcRenderer.invoke('purchases:saveQuotation', payload),
    confirmQuotationPrices: (id: string, lines: unknown[]) => ipcRenderer.invoke('purchases:confirmQuotationPrices', id, lines),
    shareQuotation: (id: string) => ipcRenderer.invoke('purchases:shareQuotation', id),
    supplierHistory: (supplierId: string) => ipcRenderer.invoke('purchases:supplierHistory', supplierId),
    billHistory: (filters?: unknown) => ipcRenderer.invoke('purchases:billHistory',filters),
    refreshProductPrices: (id: string) => ipcRenderer.invoke('purchases:refreshProductPrices',id),
    chooseBills: () => ipcRenderer.invoke('purchases:chooseBills'),
    discardBills: (token: string) => ipcRenderer.invoke('purchases:discardBills',token),
    receiptHistory: (filters?: unknown) => ipcRenderer.invoke('purchases:receiptHistory',filters),
    list:           (filters?: unknown)                             => ipcRenderer.invoke('purchases:list', filters),
    get:            (id: string)                                    => ipcRenderer.invoke('purchases:get', id),
    create:         (payload: unknown)                              => ipcRenderer.invoke('purchases:create', payload),
    update:         (id: string, payload: unknown)                  => ipcRenderer.invoke('purchases:update', id, payload),
    updateStatus:   (id: string, status: string, payload?: unknown) => ipcRenderer.invoke('purchases:updateStatus', id, status, payload),
    notifySupplier:   (id: string, options?: unknown)                 => ipcRenderer.invoke('purchases:notifySupplier', id, options),
    importExcel:      (options?: unknown)                             => ipcRenderer.invoke('purchases:importExcel', options),
    downloadTemplate: ()                                              => ipcRenderer.invoke('purchases:downloadTemplate'),
    updateInvoice:    (id: string, payload: unknown)                  => ipcRenderer.invoke('purchases:updateInvoice', id, payload),
    addAttachments:   (id: string)                                    => ipcRenderer.invoke('purchases:addAttachments', id),
    openAttachment:   (id: string)                                    => ipcRenderer.invoke('purchases:openAttachment', id),
    removeAttachment: (id: string, reason: string)                    => ipcRenderer.invoke('purchases:removeAttachment', id, reason),
  },
  investments: {
    list:   (filters?: unknown) => ipcRenderer.invoke('investments:list', filters),
    create: (payload: unknown)  => ipcRenderer.invoke('investments:create', payload),
  },

  // Returns / Refunds
  returns: {
    list:             (filters?: unknown) => ipcRenderer.invoke('returns:list', filters),
    get:              (id: string)        => ipcRenderer.invoke('returns:get', id),
    getInvoiceItems:  (invoiceId: string) => ipcRenderer.invoke('returns:getInvoiceItems', invoiceId),
    create:           (payload: unknown)  => ipcRenderer.invoke('returns:create', payload),
    cancel:           (id: string)        => ipcRenderer.invoke('returns:cancel', id),
  },

  // Cash Register
  cash: {
    getOpen:  (branchId: string)  => ipcRenderer.invoke('cash:getOpen', branchId),
    open:     (payload: unknown)  => ipcRenderer.invoke('cash:open', payload),
    close:    (payload: unknown)  => ipcRenderer.invoke('cash:close', payload),
    history:  (branchId: string)  => ipcRenderer.invoke('cash:history', branchId),
  },

  // Settings
  settings: {
    get:    ()               => ipcRenderer.invoke('settings:get'),
    update: (payload: unknown) => ipcRenderer.invoke('settings:update', payload),
    refreshBranding: ()      => ipcRenderer.invoke('settings:refreshBranding'),
    revealSecret: (key: string) => ipcRenderer.invoke('settings:revealSecret', key),
    s3Test: ()               => ipcRenderer.invoke('settings:s3Test'),
  },

  // Loyalty Points
  loyalty: {
    config: {
      get:  () => ipcRenderer.invoke('loyalty:config:get'),
      save: (cfg: unknown) => ipcRenderer.invoke('loyalty:config:save', cfg),
    },
    getBalance: (customerId: string) => ipcRenderer.invoke('loyalty:getBalance', customerId),
    earn:       (payload: unknown)   => ipcRenderer.invoke('loyalty:earn', payload),
    redeem:     (payload: unknown)   => ipcRenderer.invoke('loyalty:redeem', payload),
    adjust:     (payload: unknown)   => ipcRenderer.invoke('loyalty:adjust', payload),
    history:    (customerId: string) => ipcRenderer.invoke('loyalty:history', customerId),
  },

  // Coupons (balance-type gift vouchers)
  coupons: {
    suggest:  (query: string, customerId?: string) => ipcRenderer.invoke('coupons:suggest', query, customerId),
    create:   (payload: unknown)              => ipcRenderer.invoke('coupons:create', payload),
    list:     (filters?: unknown)             => ipcRenderer.invoke('coupons:list', filters),
    get:      (idOrCode: string)              => ipcRenderer.invoke('coupons:get', idOrCode),
    validate: (code: string)                  => ipcRenderer.invoke('coupons:validate', code),
    void:     (id: string, reason?: string)   => ipcRenderer.invoke('coupons:void', id, reason),
    reports:  (filters?: unknown)             => ipcRenderer.invoke('coupons:reports', filters),
    smartbuyDashboard: (filters?: unknown)    => ipcRenderer.invoke('coupons:smartbuyDashboard', filters),
    changeAgent: (couponId: string, newAgentId: string, reason?: string, confirmCrossBranch?: boolean) => ipcRenderer.invoke('coupons:changeAgent', couponId, newAgentId, reason, confirmCrossBranch),
  },

  // Discounts (admin-managed product/branch discount rules)
  discounts: {
    list:         (filters?: unknown)            => ipcRenderer.invoke('discounts:list', filters),
    activeMap:    (branchId?: string)             => ipcRenderer.invoke('discounts:activeMap', branchId),
    create:       (payload: unknown)              => ipcRenderer.invoke('discounts:create', payload),
    update:       (id: string, payload: unknown)  => ipcRenderer.invoke('discounts:update', id, payload),
    toggleActive: (id: string, active: boolean)   => ipcRenderer.invoke('discounts:toggleActive', id, active),
    delete:       (id: string)                    => ipcRenderer.invoke('discounts:delete', id),
  },

  // Batch / Serial / Expiry Tracking
  batches: {
    inspect: (input:unknown) => ipcRenderer.invoke('batches:inspect',input),
    list:     (filters: unknown)             => ipcRenderer.invoke('batches:list', filters),
    get:      (id: string)                   => ipcRenderer.invoke('batches:get', id),
    create:   (payload: unknown)             => ipcRenderer.invoke('batches:create', payload),
    update:   (id: string, payload: unknown) => ipcRenderer.invoke('batches:update', id, payload),
    consume:  (payload: unknown)             => ipcRenderer.invoke('batches:consume', payload),
    expiring: (days?: number)                => ipcRenderer.invoke('batches:expiring', days),
    summary:  (productId: string)            => ipcRenderer.invoke('batches:summary', productId),
  },

  // Communications (Email / SMS / WhatsApp)
  comm: {
    email: {
      test:        (testTo: string, overrideConfig?: unknown) => ipcRenderer.invoke('comm:email:test', testTo, overrideConfig),
      sendInvoice: (payload: unknown) => ipcRenderer.invoke('comm:email:sendInvoice', payload),
    },
    sms: {
      test: (testTo: string) => ipcRenderer.invoke('comm:sms:test', testTo),
      send: (payload: unknown) => ipcRenderer.invoke('comm:sms:send', payload),
    },
    whatsapp: {
      test: (testTo: string) => ipcRenderer.invoke('comm:whatsapp:test', testTo),
      send: (payload: unknown) => ipcRenderer.invoke('comm:whatsapp:send', payload),
    },
    sendInstallmentReminder: (installmentId: string) => ipcRenderer.invoke('comm:sendInstallmentReminder', installmentId),
    sendLowStockAlert:       (adminEmail?: string)    => ipcRenderer.invoke('comm:sendLowStockAlert', adminEmail),
  },

  // Reports
  reports: {
    exportExcel:            (payload: unknown)  => ipcRenderer.invoke('reports:exportExcel', payload),
    exportCsvRows:          (payload: unknown)  => ipcRenderer.invoke('reports:exportCsvRows', payload),
    exportPdf:              (payload: unknown)  => ipcRenderer.invoke('reports:exportPdf', payload),
    openFile:               (filePath: string)  => ipcRenderer.invoke('reports:openFile', filePath),
    transactions:           (filters?: unknown) => ipcRenderer.invoke('reports:transactions', filters),
    transactionDetail:      (id: string)        => ipcRenderer.invoke('reports:transactionDetail', id),
    agentCommissions:       (filters?: unknown) => ipcRenderer.invoke('reports:agentCommissions', filters),
    advancedSummary:        (filters?: unknown) => ipcRenderer.invoke('reports:advancedSummary', filters),
    exportTransactionsCsv:  (filters?: unknown) => ipcRenderer.invoke('reports:exportTransactionsCsv', filters),
  },

  // Notifications
  notifications: {
    getAll:         () => ipcRenderer.invoke('notifications:getAll'),
    getUnreadCount: () => ipcRenderer.invoke('notifications:getUnreadCount'),
    markRead:       (id: string) => ipcRenderer.invoke('notifications:markRead', id),
    delete:         (id: string) => ipcRenderer.invoke('notifications:delete', id),
    clearAll:       () => ipcRenderer.invoke('notifications:clearAll'),
    refresh:        () => ipcRenderer.invoke('notifications:refresh'),
  },

  // Device Activation + Fingerprinting
  app: {
    isActivated:        () => ipcRenderer.invoke('app:isActivated'),
    getPendingClearEvent: () => ipcRenderer.invoke('app:getPendingClearEvent'),
    onDataClearEvent: (cb: (data: { eventId: string }) => void) => {
      const listener = (_e: unknown, data: { eventId: string }) => cb(data)
      ipcRenderer.on('app:dataClearEvent', listener)
      return () => { ipcRenderer.removeListener('app:dataClearEvent', listener) }
    },
    getDeviceLockStatus: () => ipcRenderer.invoke('app:getDeviceLockStatus'),
    refreshAfterClear:  () => ipcRenderer.invoke('app:refreshAfterClear'),
    getDeviceInfo:      () => ipcRenderer.invoke('app:getDeviceInfo'),
    getActivationInfo:  () => ipcRenderer.invoke('app:getActivationInfo'),
    getVersion:         () => ipcRenderer.invoke('app:getVersion'),
    verifyCompanyKey:   (payload: unknown) => ipcRenderer.invoke('app:verifyCompanyKey', payload),
    requestCompanySwitchAccess: () => ipcRenderer.invoke('app:requestCompanySwitchAccess'),
    getCompanySwitchAccessStatus: () => ipcRenderer.invoke('app:getCompanySwitchAccessStatus'),
    verifyCompanySwitchCode: (code: string) => ipcRenderer.invoke('app:verifyCompanySwitchCode', code),
    cancelCompanySwitchAccess: () => ipcRenderer.invoke('app:cancelCompanySwitchAccess'),
    verifySupportPasscode: (passcode: string) => ipcRenderer.invoke('app:verifySupportPasscode', passcode),
    activate:           (payload: unknown) => ipcRenderer.invoke('app:activate', payload),
    restartForWorkspace:() => ipcRenderer.invoke('app:restartForWorkspace'),
    deactivate:         () => ipcRenderer.invoke('app:deactivate'),
  },

  // Backup
  backup: {
    run:        ()               => ipcRenderer.invoke('backup:run'),
    list:       ()               => ipcRenderer.invoke('backup:list'),
    delete:     (fp: string)     => ipcRenderer.invoke('backup:delete', fp),
    openFolder: ()               => ipcRenderer.invoke('backup:openFolder'),
    export:     (fp: string)     => ipcRenderer.invoke('backup:export', fp),
    getStats:   ()               => ipcRenderer.invoke('backup:getStats'),
  },

  // System Monitor
  monitor: {
    health:    () => ipcRenderer.invoke('monitor:health'),
    vacuum:    () => ipcRenderer.invoke('monitor:vacuum'),
    integrity: () => ipcRenderer.invoke('monitor:integrity'),
  },

  // License / subscription control
  license: {
    status:  () => ipcRenderer.invoke('license:status'),
    refresh: () => ipcRenderer.invoke('license:refresh'),
  },

  // Auto-updater
  updater: {
    check:    () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install:  () => ipcRenderer.invoke('update:install'),
  },

  // Events from main → renderer
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const wrappedListener = (_event: unknown, ...args: unknown[]) => listener(...args)
    ipcRenderer.on(channel, wrappedListener)
    return () => ipcRenderer.removeListener(channel, wrappedListener)
  },
}

contextBridge.exposeInMainWorld('api', api)

export type API = typeof api

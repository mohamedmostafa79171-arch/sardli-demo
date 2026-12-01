/* Sardli ordering + cashier + driver dispatch engine. LOCAL SIMULATION ONLY.
   No network, no real messages. "Outbox" entries are simulated deliveries. Money is in integer minor units (piasters/cents). */
(function(root){
const DEFAULT_CFG={
  policies:{legalReviewPending:true,refund:'استرداد كامل لو الطلب ماوصلش أو وصل غلط من طرفنا. التأخير الكبير يراجعه الدعم حالة بحالة. لا استرداد بعد التسليم الصحيح.',driver:'رسوم توصيل ثابتة لكل منطقة تظهر قبل التأكيد. وقت التوصيل تقديري وليس وعدًا.',changes:'التعديل والإلغاء مجانًا لحد قبول الكاشير. بعد القبول مفيش تعديل، والإلغاء من خلال الدعم فقط.',allowEditsAfterAccept:false,cancelAfterAccept:'support'},deliveryZones:{demo:{name:'منطقة توضيحية',fee:2000,estimate:'30–45 دقيقة تقديريًا'}},supportContact:'4support@example.invalid',merchantId:'DEMO_SHOP',currency:'EGP',deposit:{enabled:false,amount:0,terms:''},
  menu:{
    burger:{name:'برجر',price:12000,mods:{cheese:{name:'جبنة زيادة',price:1500},mushroom:{name:'مشروم',price:2500},nopickle:{name:'بدون مخلل',price:0}}},
    fries:{name:'بطاطس',price:5000,mods:{large:{name:'حجم كبير',price:1500}}},
    pizza:{name:'بيتزا',price:15000,mods:{xcheese:{name:'جبنة زيادة',price:2000}}},
    cola:{name:'كولا',price:2000,mods:{}}
  },
  discounts:[{id:'D10',type:'percent',minSubtotal:30000,value:10},{id:'D25',type:'fixed',minSubtotal:50000,value:2500}], // best single discount, no stacking
  deliveryFee:2000,maxQty:20,maxItemsPerOrder:30,
  // PLACEHOLDER timings, not decided by the user. Configurable per shop.
  driver:{acceptTimeoutMs:120000,maxRemindersPerOffer:1},
  maxCustomers:1000,maxActiveOrders:5,orderRateLimit:10,orderRateWindowMs:3600000,paymentExpiryMs:900000,maxOpenDrafts:3,maxPaymentReviews:1000,windowMs:24*3600*1000
};
function Shop(cfg,clock){
  const supplied=cfg||{};cfg=Object.assign({},DEFAULT_CFG,supplied);if(ownConfig(supplied,'deliveryFee')&&!ownConfig(supplied,'deliveryZones'))cfg.deliveryZones={demo:{name:'منطقة توضيحية',fee:supplied.deliveryFee,estimate:'وقت تقديري يحدده المحل'}};function ownConfig(o,k){return Object.prototype.hasOwnProperty.call(o,k)}cfg.driver=Object.assign({},DEFAULT_CFG.driver,(cfg&&cfg.driver)||{});
  const S={cfg,now:clock||(()=>Date.now()),orders:new Map(),seen:new Set(),refundAlertSeen:new Set(),verifiedLinks:new Map(),securityAudit:[],customers:new Map(),appeals:[],paymentReview:[],paymentLedger:[],driverSeen:new Set(),drivers:[],ptr:-1,offers:new Map(),
    lastInbound:new Map(),outbox:[],cashier:[],log:[],seq:0,nextOrder:1};
  const log=(k,d)=>S.log.push({n:S.log.length+1,t:S.now(),k,...d});
  // ---------- channel rules (simulated from Meta's documented windows) ----------
  function sendRule(channel,recipient){const li=S.lastInbound.get(channel+':'+recipient);const open=li!=null&&S.now()-li<=S.cfg.windowMs;
    if(open)return'free';return channel==='whatsapp'?'template':'blocked'}
  function send(channel,recipient,kind,text,extra){const rule=sendRule(channel,recipient);
    const m={simulated:true,channel,to:recipient,kind,text,rule,delivered:rule!=='blocked',t:S.now(),...extra};S.outbox.push(m);
    if(rule==='blocked'){log('send_blocked',{channel,to:recipient,kind});S.cashier.push({simulated:true,type:'ALERT_SEND_BLOCKED',orderId:extra&&extra.orderId,channel,to:recipient,kind,t:S.now()})}return m}
  // ---------- trusted pricing boundary, simulated locally; production must run on server ----------
  const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  const finiteQuote=q=>['subtotal','discount','deliveryFee','total'].every(k=>Number.isSafeInteger(q[k])&&q[k]>=0);
  const orderPrice=o=>{const q=price(o.lines,o.details.fulfillment);const zone=S.cfg.deliveryZones&&S.cfg.deliveryZones[o.details.zoneId];if(o.details.fulfillment==='delivery'&&zone){q.total+=zone.fee-q.deliveryFee;q.deliveryFee=zone.fee;q.zoneName=zone.name;q.estimate=zone.estimate}return q};
  const detailsOK=o=>!!o.details.name&&/^\+[1-9][0-9]{7,14}$/.test(o.details.phone)&&['delivery','pickup'].includes(o.details.fulfillment)&&(o.details.fulfillment==='pickup'||o.details.address.trim().length>=5);
  function price(lines,fulfillment='delivery'){let sub=0;for(const l of lines){if(validateLine(l))throw Error('invalid price line');const it=S.cfg.menu[l.itemId];let p=it.price;for(const m of l.mods)p+=it.mods[m].price;sub+=p*l.qty}
    let best=null;for(const d of S.cfg.discounts){if(sub<d.minSubtotal)continue;const amt=d.type==='percent'?Math.floor(sub*d.value/100):Math.min(d.value,sub);if(!best||amt>best.amount)best={id:d.id,amount:amt}}
    const discount=best?best.amount:0;const fee=lines.length&&fulfillment==='delivery'?S.cfg.deliveryFee:0;
    return{subtotal:sub,discount,discountId:best?best.id:null,deliveryFee:fee,total:sub-discount+fee}}
  function validateLine(l){const it=S.cfg.menu[l&&l.itemId];if(!l||!own(S.cfg.menu,l.itemId)||!it)return'unknown item';if(!Number.isInteger(l.qty)||l.qty<1||l.qty>S.cfg.maxQty)return'bad quantity';
    const mods=l.mods||[];if(!Array.isArray(mods)||new Set(mods).size!==mods.length)return'bad modifiers';for(const m of mods)if(!own(it.mods,m)||!it.mods[m])return'unknown modifier';return null}
  const cashierNote=(o,type,extra)=>S.cashier.push({simulated:true,type,orderId:o.id,rev:o.rev,t:S.now(),total:o.quote.total,lines:o.lines.map(l=>({...l})),notes:o.notes,details:{...o.details},phoneVerified:o.phoneVerified,deposit:{...o.deposit},paymentMethod:o.paymentMethod,paymentStatus:o.paymentStatus,...extra});
  // ---------- customer messages ----------
  // msg: {id, channel, customerId, action, ...}. Idempotent by msg.id.
  function customer(msg){
    if(!msg||!['accept_terms','appeal','start','details','add','remove','note','review','approve','cancel','payment_method'].includes(msg.action))return{ok:false,error:'unknown action'};
    if(msg.action==='accept_terms'&&(msg.version!=='draft-v1'||msg.accepted!==true))return{ok:false,error:'explicit current terms acceptance required'};
    if(!msg||typeof msg.customerId!=='string'||!msg.customerId||msg.customerId.length>100||!['whatsapp','instagram','messenger'].includes(msg.channel))return{ok:false,error:'invalid identity'};
    if(!S.customers.has(msg.channel+':'+msg.customerId)&&S.customers.size>=S.cfg.maxCustomers){if(!S.capacityAlerted){S.capacityAlerted=true;S.cashier.push({simulated:true,type:'ALERT_CUSTOMER_CAPACITY',t:S.now()})}return{ok:false,error:'customer capacity reached'}};
    if(msg&&msg.customerId){const principal=msg.channel+':'+msg.customerId;let c=S.customers.get(principal);if(!c){c={terms:null,banned:false};S.customers.set(principal,c)}
      const verified=S.verifiedLinks.get(principal);if(verified&&[...S.customers.entries()].some(([p,x])=>x.banned&&S.verifiedLinks.get(p)===verified))c.banned=true;
      if(c.banned&&msg.action==='accept_terms')return{ok:false,error:'banned, support review required',supportContact:S.cfg.supportContact||null,supportChannel:'dedicated_support_only'};
      if(msg.action==='accept_terms'){if(msg.version!=='draft-v1'||msg.accepted!==true)return{ok:false,error:'explicit current terms acceptance required'};if(c.terms===msg.version)return{ok:true,duplicate:true};c.terms=msg.version;S.securityAudit.push({simulated:true,type:'TERMS_ACCEPTED',principal,version:c.terms,t:S.now()});return{ok:true}}
      if(msg.action==='appeal'){if(!c.banned)return{ok:false,error:'no active ban'};if(!S.appeals.some(x=>x.principal===principal&&x.status==='pending'))S.appeals.push({principal,status:'pending',simulated:true,t:S.now()});return{ok:true,pending:'support review required',supportContact:S.cfg.supportContact||null,supportChannel:'dedicated_support_only'}}
      if(c.banned&&msg.action!=='cancel')return{ok:false,error:'banned, support review required',supportContact:S.cfg.supportContact||null,supportChannel:'dedicated_support_only'};
      if(!c.terms)return{ok:false,error:'accept terms before ordering'};
    }
    if(!msg||!msg.id||!msg.customerId||!['whatsapp','instagram','messenger'].includes(msg.channel))return{ok:false,error:'invalid message identity'};
    const key=JSON.stringify([msg.channel,msg.customerId,msg.id]);if(S.seen.has(key))return{ok:true,duplicate:true};
    const result=customerInner(msg);if(result.ok)S.seen.add(key);return result;
  }
  function customerInner(msg){
    const key=msg.channel+':'+msg.customerId;S.lastInbound.set(key,S.now());
    let o=msg.orderId?S.orders.get(msg.orderId):null;
    if(msg.action==='start'){const active=[...S.orders.values()].filter(x=>x.customer===msg.customerId&&x.channel===msg.channel&&!['cancelled','delivered','settled'].includes(x.status));if(active.length>=S.cfg.maxActiveOrders)return{ok:false,error:'active order cap reached'};const c=S.customers.get(msg.channel+':'+msg.customerId);c.starts=(c.starts||[]).filter(t=>S.now()-t<S.cfg.orderRateWindowMs);if(c.starts.length>=S.cfg.orderRateLimit)return{ok:false,error:'order rate limit reached'};if([...S.orders.values()].filter(x=>x.customer===msg.customerId&&x.channel===msg.channel&&['draft','awaiting_approval','awaiting_deposit'].includes(x.status)).length>=S.cfg.maxOpenDrafts)return{ok:false,error:'open draft limit reached'};o={id:'O'+(S.nextOrder++),channel:msg.channel,customer:msg.customerId,lines:[],notes:'',details:{name:'',phone:'',fulfillment:'delivery',address:''},phoneVerified:false,deposit:{status:'disabled'},rev:1,status:'draft',quote:price([]),approved:null,everApproved:false,history:[]};c.starts.push(S.now());S.orders.set(o.id,o);log('order_created',{id:o.id});return{ok:true,orderId:o.id}}
    if(!o)return{ok:false,error:'unknown order'};
    if(o.customer!==msg.customerId||o.channel!==msg.channel)return{ok:false,error:'not your order'};
    const editable=o.deposit.status!=='simulated_paid'&&['draft','awaiting_approval','confirmed','awaiting_deposit'].includes(o.status);
    const reopen=()=>{ // an edit after approval opens a new revision that needs approval of the new total
      if(o.status==='draft')return;
      if(o.everApproved)cashierNote(o,'REVISION_PENDING');
      if(o.deposit.requestId){o.oldPaymentRequests=o.oldPaymentRequests||[];o.oldPaymentRequests.push({...o.deposit})}o.paymentStatus='not_paid';o.rev++;o.status='draft';o.approved=null;o.deposit={status:'disabled'};log('revision_opened',{id:o.id,rev:o.rev})};
    switch(msg.action){
      case'payment_method':{if(!editable)return{ok:false,error:'order locked'};if(!['card','cash'].includes(msg.method))return{ok:false,error:'choose card or cash'};reopen();o.paymentMethod=msg.method;o.quote=orderPrice(o);return{ok:true}}
      case'details':{if(!editable)return{ok:false,error:'order locked'};const d=msg.details||{};if(typeof d.name!=='string'||/[\x00-\x1f<>]/.test(d.name)||d.name.trim().length<2||d.name.length>100)return{ok:false,error:'name required'};if(typeof d.phone!=='string'||!/^\+[1-9][0-9]{7,14}$/.test(d.phone))return{ok:false,error:'international phone format required, not verified'};if(!['pickup','delivery'].includes(d.fulfillment))return{ok:false,error:'bad fulfillment'};if(d.fulfillment==='delivery'&&(typeof d.address!=='string'||d.address.trim().length<5||!/[A-Za-z0-9\u0621-\u064a]/.test(d.address)||/[\x00-\x1f<>]/.test(d.address)||d.address.length>300))return{ok:false,error:'delivery address required'};if(d.fulfillment==='delivery'&&S.cfg.deliveryZones){const zones=Object.keys(S.cfg.deliveryZones);if(!d.zoneId&&zones.length===1)d.zoneId=zones[0];if(!own(S.cfg.deliveryZones,d.zoneId))return{ok:false,error:'choose delivery zone'}}reopen();o.details={zoneId:d.zoneId||null,name:d.name.trim(),phone:d.phone,fulfillment:d.fulfillment,address:d.fulfillment==='delivery'?d.address.trim():''};o.phoneVerified=false;o.quote=orderPrice(o);return{ok:true,phoneVerified:false}}
      case'add':{if(!editable)return{ok:false,error:'order locked'};const e=validateLine(msg.line);if(e)return{ok:false,error:e};
        const n=o.lines.reduce((s,l)=>s+l.qty,0)+msg.line.qty;if(n>S.cfg.maxItemsPerOrder)return{ok:false,error:'too many items'};
        reopen();o.lines.push({itemId:msg.line.itemId,qty:msg.line.qty,mods:[...(msg.line.mods||[])]});o.quote=orderPrice(o);return{ok:true,quote:o.quote}}
      case'remove':{if(!editable)return{ok:false,error:'order locked'};if(!Number.isInteger(msg.index)||!o.lines[msg.index])return{ok:false,error:'no such line'};
        reopen();o.lines.splice(msg.index,1);o.quote=orderPrice(o);return{ok:true,quote:o.quote}}
      case'note':{if(!editable)return{ok:false,error:'order locked'};if(typeof msg.text!=='string'||msg.text.length>300)return{ok:false,error:'bad note'};
        reopen();o.notes=msg.text;return{ok:true}}
      case'review':{if(o.status!=='draft')return{ok:false,error:'nothing to review'};if(!o.lines.length)return{ok:false,error:'empty order'};
        if(!detailsOK(o))return{ok:false,error:'complete customer details first'};
        o.quote=orderPrice(o);
        if(!finiteQuote(o.quote))return{ok:false,error:'invalid quote'};const dep=S.cfg.deposit;if(!o.paymentMethod)return{ok:false,error:'choose payment method'};if(dep.enabled||o.paymentMethod==='card'){if(o.paymentMethod!=='card'&&(!Number.isInteger(dep.amount)||dep.amount<=0||dep.amount>o.quote.total||!dep.terms))return{ok:false,error:'deposit configuration incomplete'};o.deposit={status:'quoted',requestId:'DEP-'+o.id+'-R'+o.rev,amount:o.paymentMethod==='card'?o.quote.total:dep.amount,terms:o.paymentMethod==='card'?'دفع كامل بالبطاقة، محاكاة فقط. الإلغاء والاسترداد يحتاجان مراجعة المحل؛ لا دفع حقيقي.':dep.terms,rev:o.rev,expiresAt:S.now()+S.cfg.paymentExpiryMs}}o.status='awaiting_approval';send(o.channel,o.customer,'order_review','Review order '+o.id+' rev '+o.rev+', total '+o.quote.total,{orderId:o.id,rev:o.rev,total:o.quote.total,policies:{...S.cfg.policies},deliveryEstimate:'تقديري وليس وعدًا'});return{ok:true,quote:o.quote,rev:o.rev,policies:{...S.cfg.policies}}}
      case'approve':{if(!detailsOK(o)||!finiteQuote(o.quote))return{ok:false,error:'invalid details or quote'};if(o.status!=='awaiting_approval')return{ok:false,error:'not awaiting approval'};
        if(msg.rev!==o.rev||msg.total!==o.quote.total)return{ok:false,error:'approval does not match current revision and total'};
        if((S.cfg.deposit.enabled||o.paymentMethod==='card')&&msg.depositTermsAccepted!==true)return{ok:false,error:'deposit terms need explicit agreement'};
        o.everApproved=true;o.approved={rev:o.rev,total:o.quote.total,t:S.now()};o.status=(S.cfg.deposit.enabled||o.paymentMethod==='card')?'awaiting_deposit':'confirmed';o.paymentStatus=o.status==='confirmed'?'cash_to_collect':'awaiting_provider';if(o.status==='confirmed')cashierNote(o,o.rev===1?'NEW':'UPDATE');
        send(o.channel,o.customer,'order_confirmed',o.status==='awaiting_deposit'?'Order '+o.id+' awaiting deposit, not sent to cashier':'Order '+o.id+' sent to the cashier',{orderId:o.id});return{ok:true}}
      case'cancel':{if(o.acceptedAt!=null&&!['cancelled','delivered'].includes(o.status)){if(!o.cancelRequested){o.cancelRequested=true;cashierNote(o,'SUPPORT_CANCEL_REQUEST')}return{ok:true,pending:'support cancellation review required',supportContact:S.cfg.supportContact||null,supportChannel:'dedicated_support_only'}}if(o.cancelRequested)return{ok:true,pending:'cancellation already requested'};if(o.deposit.status==='simulated_paid'){o.cancelRequested=true;cashierNote(o,'CANCEL_REQUEST');S.paymentReview.push({simulated:true,reason:'paid order cancellation requires refund review',orderId:o.id,transactionId:o.deposit.transactionId,t:S.now()});return{ok:true,pending:'cashier cancellation and refund review required'}}if(['cancelled','delivered'].includes(o.status))return{ok:false,error:'already closed'};
        if(['draft','awaiting_approval','confirmed','awaiting_deposit'].includes(o.status)){if(o.deposit.status==='quoted'){o.deposit.invalidatedRequestId=o.deposit.requestId;o.deposit.status='voided_simulated';cashierNote(o,'PAYMENT_REQUEST_VOIDED')}o.paymentStatus=o.deposit.status==='simulated_paid'?'refund_review':'cancelled_unpaid';o.status='cancelled';send(o.channel,o.customer,'cancelled','Order '+o.id+' cancelled, any pending payment request is invalid in this simulation',{orderId:o.id});if(o.everApproved)cashierNote(o,'CANCEL');releaseOrderDriver(o,'customer cancelled');return{ok:true}}
        o.cancelRequested=true;cashierNote(o,'CANCEL_REQUEST');log('cancel_requested_late',{id:o.id});return{ok:true,pending:'cashier must decide, order already in preparation or delivery'}}
    }
    return{ok:false,error:'unknown action'}
  }
  // ---------- cashier ----------
  function cashier(a){const o=S.orders.get(a.orderId);if(!o)return{ok:false,error:'unknown order'};
    if(a.action==='release_hold'){if(!o.securityHold)return{ok:false,error:'no security hold'};const c=S.customers.get(o.channel+':'+o.customer);if(c?.banned)return{ok:false,error:'customer still banned'};o.securityHold=false;cashierNote(o,'SECURITY_HOLD_RELEASED');if(o.status==='unassigned')dispatch(o.id,true);return{ok:true}}
    if(a.action==='pickup_collected'){if(o.details.fulfillment!=='pickup'||o.status!=='ready'||o.securityHold)return{ok:false,error:'pickup not ready'};o.status='delivered';cashierNote(o,'PICKUP_COLLECTED');send(o.channel,o.customer,'pickup_collected','تم استلام الطلب من المحل',{orderId:o.id});return{ok:true}}
    if(a.action==='cash_collected'){if(o.status!=='delivered'||!['cash_to_collect','simulated_deposit_paid'].includes(o.paymentStatus))return{ok:false,error:'not awaiting cash collection'};if(a.amount!==o.quote.total-(o.deposit.paid||0))return{ok:false,error:'collection amount mismatch'};o.paymentStatus='simulated_cash_settled';cashierNote(o,'CASH_SETTLED');return{ok:true}}
    if(a.action==='accept'){if(o.securityHold)return{ok:false,error:'security hold'};if(o.status!=='confirmed')return{ok:false,error:'not confirmed'};o.status='accepted';o.acceptedAt=S.now();send(o.channel,o.customer,'accepted','Order '+o.id+' accepted',{orderId:o.id});return{ok:true}}
    if(a.action==='ready'){if(o.securityHold)return{ok:false,error:'security hold'};if(o.status!=='accepted')return{ok:false,error:'not accepted'};o.status='ready';if(o.details.fulfillment==='pickup'){send(o.channel,o.customer,'ready_for_pickup','Order '+o.id+' ready for pickup',{orderId:o.id});cashierNote(o,'READY_FOR_PICKUP');return{ok:true,status:'ready_for_pickup'}}return dispatch(o.id)}
    if(a.action==='cancel_reject'){if(!o.cancelRequested)return{ok:false,error:'no pending cancellation'};o.cancelRequested=false;cashierNote(o,'CANCEL_REJECTED',{reason:a.reason||''});send(o.channel,o.customer,'cancel_rejected','Cancellation request rejected: '+(a.reason||'contact cashier'),{orderId:o.id});return{ok:true}}
    if(a.action==='cancel_accept'){if(o.acceptedAt!=null&&a.supportApproved!==true)return{ok:false,error:'support approval required after cashier acceptance'};if(!o.cancelRequested)return{ok:false,error:'no pending cancellation'};return cashier({...a,action:'cancel'})}
    if(a.action==='cancel'){if(['cancelled','delivered'].includes(o.status))return{ok:false,error:'already closed'};if(o.deposit.status==='simulated_paid')S.paymentReview.push({simulated:true,reason:'cashier cancelled paid order, refund unresolved',orderId:o.id,transactionId:o.deposit.transactionId,t:S.now()});if(['cancelled','delivered'].includes(o.status))return{ok:false,error:'already closed'};if(o.deposit.status==='quoted'){o.deposit.invalidatedRequestId=o.deposit.requestId;o.deposit.status='voided_simulated';cashierNote(o,'PAYMENT_REQUEST_VOIDED')}o.cancelRequested=false;o.paymentStatus=o.deposit.status==='simulated_paid'?'refund_review':'cancelled_unpaid';o.status='cancelled';send(o.channel,o.customer,'cancelled','Order '+o.id+' cancelled by cashier'+(a.reason?': '+a.reason:'')+(o.deposit.status==='simulated_paid'?'; refund requires review':''),{orderId:o.id});releaseOrderDriver(o,'cashier cancelled');return{ok:true}}
    if(a.action==='redispatch'){if(!['unassigned'].includes(o.status))return{ok:false,error:'not unassigned'};return dispatch(o.id,true)}
    return{ok:false,error:'unknown action'}}
  // ---------- drivers ----------
  function addDriver(d){if(!d||!d.id||!d.name||S.drivers.some(x=>x.id===d.id))return{ok:false,error:'invalid or duplicate driver'};S.drivers.push({id:d.id,name:d.name,channel:'whatsapp',optedIn:!!d.optedIn,status:d.status||'offline',location:d.status==='available'?'arrived':'unknown'});return{ok:true}}
  const drv=id=>S.drivers.find(d=>d.id===id);
  const eligible=d=>d.optedIn&&['available','returning'].includes(d.status)&&![...S.offers.values()].some(f=>f.driverId===d.id)&&![...S.orders.values()].some(o=>o.driverId===d.id&&['reserved','assigned'].includes(o.status));
  function nextDriver(tried){const n=S.drivers.length;for(let i=1;i<=n;i++){const d=S.drivers[(S.ptr+i)%n];if(eligible(d)&&!tried.has(d.id))return d}return null}
  function dispatch(orderId,fresh){const o=S.orders.get(orderId);if(!o)return{ok:false,error:'unknown order'};if(o.securityHold)return{ok:false,error:'security hold, cashier review required'};
    if(!['ready','unassigned'].includes(o.status))return{ok:false,error:'order not ready'};
    if(S.offers.has(orderId))return{ok:true,already:true};
    o.status='dispatching';return offerNext(o,new Set())}
  function offerNext(o,tried){const d=nextDriver(tried);
    if(!d){o.status='unassigned';S.offers.delete(o.id);cashierNote(o,'ALERT_UNASSIGNED',{reason:tried.size?'every available driver declined or did not answer':'no driver available'});log('unassigned',{id:o.id});return{ok:true,status:'unassigned'}}
    S.ptr=S.drivers.indexOf(d);const off={orderId:o.id,driverId:d.id,offeredAt:S.now(),reminders:0,tried:new Set([...tried,d.id]),lastPing:S.now()};S.offers.set(o.id,off);
    send('whatsapp',d.id,'job_offer','Delivery offer '+o.id+' (accept or decline)',{orderId:o.id});log('offer',{id:o.id,driver:d.id});return{ok:true,status:'offered',driver:d.id}}
  function driverReply(a){const key=JSON.stringify([a.driverId,a.id]);if(a.id&&S.driverSeen.has(key))return{ok:true,duplicate:true};const r=driverInner(a);if(a.id&&r.ok)S.driverSeen.add(key);return r}
  function driverInner(a){
    const o=S.orders.get(a.orderId);const off=S.offers.get(a.orderId);S.lastInbound.set('whatsapp:'+a.driverId,S.now());
    if(['available','returning','arrived','busy','offline'].includes(a.action)){const d=drv(a.driverId);if(!d)return{ok:false,error:'unknown driver'};
      const active=[...S.orders.values()].some(x=>x.driverId===d.id&&x.status==='assigned');
      const reserved=[...S.orders.values()].some(x=>x.driverId===d.id&&x.status==='reserved');
      if(active&&a.action!=='busy')return{ok:false,error:'finish the current delivery first'};
      if(reserved&&!['arrived'].includes(a.action))return{ok:false,error:'resolve reserved order first'};
      if(a.action==='arrived'||a.action==='available'){d.location='arrived';d.status=reserved?'reserved':'available'}
      else if(a.action==='returning'){if(!['awaiting_return','available','returning'].includes(d.status))return{ok:false,error:'driver not ready to return'};d.location='en_route_back';d.status='returning'}
      else d.status=a.action;
      S.cashier.push({simulated:true,type:'DRIVER_STATUS',driverId:d.id,status:d.status,location:d.location,t:S.now()});
      if(['busy','offline'].includes(a.action)){for(const off of [...S.offers.values()])if(off.driverId===d.id){send('whatsapp',off.driverId,'offer_expired','Offer '+off.orderId+' expired or withdrawn',{orderId:off.orderId});S.offers.delete(off.orderId);offerNext(S.orders.get(off.orderId),off.tried)}}
      else retryUnassigned();
      return{ok:true}}
    if(!o)return{ok:false,error:'unknown order'};
    if(a.action==='accept'||a.action==='decline'){
      if(!off||off.driverId!==a.driverId){log('stale_reply',{id:a.orderId,driver:a.driverId});return{ok:false,error:'offer is not active for this driver'}}
      if(a.action==='decline'){send('whatsapp',off.driverId,'offer_expired','Offer '+o.id+' is no longer active',{orderId:o.id});S.offers.delete(o.id);return offerNext(o,off.tried)}
      const d=drv(a.driverId);if(!['available','returning'].includes(d.status)){send('whatsapp',off.driverId,'offer_expired','Offer '+o.id+' is no longer active',{orderId:o.id});S.offers.delete(o.id);return offerNext(o,off.tried)}
      d.status='reserved';o.driverId=d.id;o.status='reserved';S.offers.delete(o.id);S.ptr=S.drivers.indexOf(d);
      cashierNote(o,'DRIVER_RESERVED',{driverId:d.id,location:d.location});return{ok:true}}
    if(a.action==='pickup'){const d=drv(a.driverId);if(o.status!=='reserved'||o.driverId!==a.driverId)return{ok:false,error:'not your reserved order'};if(d.location!=='arrived')return{ok:false,error:'driver has not arrived at restaurant'};o.status='assigned';d.status='busy';d.location='on_delivery';cashierNote(o,'PICKED_UP',{driverId:d.id});send(o.channel,o.customer,'driver_assigned','Order '+o.id+' is on its way',{orderId:o.id});return{ok:true}}
    if(a.action==='delivered'){if(o.status!=='assigned'||o.driverId!==a.driverId)return{ok:false,error:'not your active delivery'};
      o.status='delivered';const d=drv(a.driverId);d.status='awaiting_return';d.location='customer';cashierNote(o,'DELIVERED',{driverId:d.id});send(o.channel,o.customer,'delivered','Order '+o.id+' delivered',{orderId:o.id});retryUnassigned();return{ok:true}}
    return{ok:false,error:'unknown action'}}
  function releaseOrderDriver(o,why){const off=S.offers.get(o.id);if(off){S.offers.delete(o.id);send('whatsapp',off.driverId,'offer_withdrawn','Offer '+o.id+' withdrawn: '+why,{orderId:o.id})}
    if(o.driverId){const d=drv(o.driverId);if(d){d.status=d.location==='en_route_back'?'returning':(d.location==='arrived'?'available':'awaiting_return');send('whatsapp',d.id,'delivery_cancelled','Delivery '+o.id+' cancelled: '+why,{orderId:o.id})}o.driverId=null}}
  // an unassigned order is retried only when a driver becomes available (event-driven, no polling loop)
  function retryUnassigned(){for(const o of [...S.orders.values()].filter(x=>x.status==='unassigned'))dispatch(o.id,true)}
  // ---------- timers: call tick() as time passes. Bounded: <= maxReminders per offer, then next driver ----------
  function tick(){const now=S.now();for(const o of S.orders.values())if(o.status==='awaiting_deposit'&&o.deposit.expiresAt<=now){cashier({orderId:o.id,action:'cancel',reason:'انتهت مهلة الدفع التجريبية'})}const T=S.cfg.driver.acceptTimeoutMs;
    for(const off of [...S.offers.values()]){const o=S.orders.get(off.orderId);if(now-off.lastPing<T)continue;
      if(off.reminders<S.cfg.driver.maxRemindersPerOffer){off.reminders++;off.lastPing=now;send('whatsapp',off.driverId,'job_reminder','Reminder: delivery offer '+off.orderId,{orderId:off.orderId});log('reminder',{id:off.orderId,driver:off.driverId,n:off.reminders})}
      else{log('no_answer',{id:off.orderId,driver:off.driverId});send('whatsapp',off.driverId,'offer_expired','Offer '+off.orderId+' expired or withdrawn',{orderId:off.orderId});S.offers.delete(off.orderId);offerNext(o,off.tried)}}}
  function driverMessage(a){const aliases={'سلمت':'delivered','راجع':'returning','وصلت':'arrived','استلمت':'pickup'};const action=aliases[String(a.text||'').trim()];return action?driverReply({...a,action}):{ok:false,error:'unknown short status, use buttons'};}
  // LOCAL TEST ADAPTER ONLY. A production adapter must authenticate provider signature, merchant, order, currency, amount and unique transaction ID.
  function simulateVerifiedIdentity(e){if(e?.simulated!==true||e?.serverVerified!==true||!/^\+[1-9][0-9]{7,14}$/.test(e.phone))return{ok:false,error:'verified test identity required'};const principal=e.channel+':'+e.customerId;if(!S.customers.has(principal))return{ok:false,error:'unknown customer'};S.verifiedLinks.set(principal,e.phone);S.securityAudit.push({simulated:true,type:'VERIFIED_LINK',principal,t:S.now()});return{ok:true}}
  function simulateSecurityFinding(e){if(!e||e.simulated!==true||e.confirmed!==true||!['fake_payment','tampering','attack'].includes(e.kind))return{ok:false,error:'confirmed test finding required'};const principal=e.channel+':'+e.customerId,c=S.customers.get(principal);if(!c)return{ok:false,error:'unknown customer'};if(!c.banned){c.banned=true;const open=[...S.orders.values()].filter(o=>o.channel===e.channel&&o.customer===e.customerId&&!['cancelled','delivered','settled'].includes(o.status));S.cashier.push({simulated:true,type:'ALERT_BANNED_CUSTOMER',principal,orderIds:open.map(o=>o.id),t:S.now()});for(const o of open){o.securityHold=true;if(o.status!=='assigned'){releaseOrderDriver(o,'security review hold');if(['dispatching','reserved'].includes(o.status))o.status='unassigned'}cashierNote(o,'SECURITY_HOLD',{driverId:o.driverId||null,alreadyInDelivery:o.status==='assigned'})} S.securityAudit.push({simulated:true,type:'AUTO_BAN',principal,kind:e.kind,evidenceRef:e.evidenceRef||'local-test',t:S.now()})}return{ok:true}}
  function simulateSupportDecision(e){if(!e||e.simulated!==true||e.supportReviewed!==true||!e.reason)return{ok:false,error:'support review required'};const principal=e.channel+':'+e.customerId,c=S.customers.get(principal);if(!c||!c.banned||typeof e.liftBan!=='boolean')return{ok:false,error:'active ban and explicit decision required'};const linkedPhone=S.verifiedLinks.get(principal);const affected=[...S.customers.entries()].filter(([p])=>p===principal||(linkedPhone&&S.verifiedLinks.get(p)===linkedPhone));for(const [p,x]of affected){x.banned=!e.liftBan;if(e.liftBan)S.cashier.push({simulated:true,type:'ALERT_HOLD_RELEASE_AVAILABLE',principal:p,orderIds:[...S.orders.values()].filter(o=>o.securityHold&&o.channel+':'+o.customer===p).map(o=>o.id),t:S.now()})}for(const a of S.appeals)if(a.principal===principal&&a.status==='pending')a.status=e.liftBan?'lifted':'upheld';S.securityAudit.push({simulated:true,type:'SUPPORT_DECISION',principal,lifted:!!e.liftBan,reason:e.reason,t:S.now()});return{ok:true}}
  const paymentSeen=new Map();
  function simulateProviderEvent(e){
    const review=reason=>{const key=JSON.stringify([reason,e.id,e.orderId,e.amount,e.currency,e.requestId,e.customerId]);const prior=S.paymentReview.find(x=>x.key===key);if(prior)prior.repeats=(prior.repeats||1)+1;else if(S.paymentReview.length<S.cfg.maxPaymentReviews)S.paymentReview.push({key,simulated:true,reason,event:{...e},t:S.now()});else S.reviewOverflow=(S.reviewOverflow||0)+1;return{ok:false,review:true,error:reason}};
    if(S.cfg.simulatorPayments!==true||!e.simulated||!e.providerConfirmed)return review('untrusted or customer-claimed payment');
    if(!e.id)return review('missing transaction id');
    if(paymentSeen.has(e.id))return review('duplicate or replayed transaction');
    const o=S.orders.get(e.orderId);
    if(!o)return review('unknown order');
    if(e.merchantId!==S.cfg.merchantId||e.customerId!==o.customer)return review('merchant/customer mismatch');
    if(e.requestId!==o.deposit.requestId&&!(o.oldPaymentRequests||[]).some(r=>r.requestId===e.requestId))return review('merchant/customer/request mismatch');
    if((o.oldPaymentRequests||[]).some(r=>r.requestId===e.requestId)){if(!S.refundAlertSeen.has(e.id)){S.refundAlertSeen.add(e.id);S.cashier.push({simulated:true,type:'ALERT_REFUND_REVIEW',orderId:o.id,transactionId:e.id})}return review('payment on superseded request, refund required')}
    if(o.status==='cancelled'&&e.requestId===o.deposit.invalidatedRequestId)return review('late payment on voided request, refund or void review required');
    if(o.status!=='awaiting_deposit'||o.rev!==e.rev||o.deposit.amount!==e.amount||e.currency!==S.cfg.currency)return review('status/revision/amount/currency mismatch');
    paymentSeen.set(e.id,{...e});S.paymentLedger.push({simulated:true,...e});o.deposit.status='simulated_paid';o.paymentStatus=o.paymentMethod==='card'?'simulated_card_paid_full':'simulated_deposit_paid';o.deposit.transactionId=e.id;o.deposit.paid=e.amount;o.deposit.balance=o.quote.total-e.amount;o.status='confirmed';cashierNote(o,o.rev===1?'NEW':'UPDATE');return{ok:true}
  }
  return{S,customer,simulateVerifiedIdentity,simulateSecurityFinding,simulateSupportDecision,cashier,addDriver,driverReply,driverMessage,simulateProviderEvent,tick,price,sendRule,drv};
}
const api={Shop,DEFAULT_CFG};
if(typeof module!=='undefined')module.exports=api;else root.SardliSim=api;
})(this);

package dev.one.modules

import android.app.Activity
import android.content.ContextWrapper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.Purchase.PurchaseState
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import dev.onejs.one.source.OneModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

data class PlayReceipt(val productId: String, val token: String, val pending: Boolean)

private val foreground = MutableStateFlow<Activity?>(null)

private tailrec fun android.content.Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

@Composable
fun PlayBillingHost(modifier: Modifier = Modifier) {
    val activity = LocalContext.current.activity()
    DisposableEffect(activity) {
        foreground.value = activity
        onDispose { if (foreground.value === activity) foreground.value = null }
    }
}

private fun BillingResult.ensureSuccess() {
    check(responseCode == BillingResponseCode.OK) { debugMessage.ifBlank { "Play Billing error $responseCode" } }
}

private fun receipts(purchases: List<Purchase>): List<PlayReceipt> =
    purchases.mapNotNull { purchase ->
        val id = purchase.products.singleOrNull() ?: return@mapNotNull null
        when (purchase.purchaseState) {
            PurchaseState.PURCHASED -> PlayReceipt(id, purchase.purchaseToken, false)
            PurchaseState.PENDING -> PlayReceipt(id, "", true)
            else -> null
        }
    }

private suspend fun BillingClient.products(ids: List<String>, type: String): List<ProductDetails> =
    if (ids.isEmpty()) emptyList()
    else suspendCancellableCoroutine { continuation ->
        val products = ids.map {
            QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(type).build()
        }
        queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(products).build()) { result, details ->
            continuation.resumeWith(runCatching { result.ensureSuccess(); details.productDetailsList })
        }
    }

private suspend fun BillingClient.owned(type: String): List<PlayReceipt> =
    suspendCancellableCoroutine { continuation ->
        queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build()) { result, items ->
            continuation.resumeWith(runCatching { result.ensureSuccess(); receipts(items) })
        }
    }

// Show the regular monthly base plan and the default one-time purchase option.
private fun ProductDetails.offer(): Pair<String, String?>? {
    if (productType == ProductType.INAPP) {
        return oneTimePurchaseOfferDetails?.let { it.formattedPrice to it.offerToken }
    }
    val plan = subscriptionOfferDetails?.firstOrNull { it.basePlanId == "monthly" && it.offerId == null }
        ?: return null
    return plan.pricingPhases.pricingPhaseList.last().formattedPrice to plan.offerToken
}

object PlayBilling : OneModule {
    private var client: BillingClient? = null
    private val connecting = Mutex()
    private var emit: ((String, List<PlayReceipt>) -> Unit)? = null

    fun onUpdate(listener: (String, List<PlayReceipt>) -> Unit) {
        emit = listener
    }

    private suspend fun connect(): BillingClient = connecting.withLock {
        val activity = withTimeout(10000L) { foreground.filterNotNull().first() }
        client?.let { return@withLock it }
        val billing = BillingClient.newBuilder(activity.applicationContext)
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .setListener { result, purchases ->
                when (result.responseCode) {
                    BillingResponseCode.OK -> emit?.invoke("purchased", receipts(purchases.orEmpty()))
                    BillingResponseCode.USER_CANCELED -> emit?.invoke("cancelled", emptyList())
                    else -> emit?.invoke("failed", emptyList())
                }
            }.build()
        try {
            withTimeout(15000L) {
                suspendCancellableCoroutine<Unit> { continuation ->
                    billing.startConnection(object : BillingClientStateListener {
                        override fun onBillingServiceDisconnected() {} // Auto-reconnect on the next call.
                        override fun onBillingSetupFinished(result: BillingResult) {
                            continuation.resumeWith(runCatching { result.ensureSuccess() })
                        }
                    })
                }
            }
            client = billing
            billing
        } catch (error: Throwable) {
            billing.endConnection()
            throw error
        }
    }

    suspend fun prices(plans: List<String>, topups: List<String>): Map<String, String> =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val items = billing.products(plans, ProductType.SUBS) + billing.products(topups, ProductType.INAPP)
            items.mapNotNull { item -> item.offer()?.let { item.productId to it.first } }.toMap()
        }

    suspend fun restore(): List<PlayReceipt> = withContext(Dispatchers.Main.immediate) {
        val billing = connect()
        billing.owned(ProductType.SUBS) + billing.owned(ProductType.INAPP)
    }

    suspend fun buy(id: String, subscription: Boolean, price: String, account: String): Unit =
        withContext(Dispatchers.Main.immediate) {
            val billing = connect()
            val type = if (subscription) ProductType.SUBS else ProductType.INAPP
            // Play offer tokens can expire. Re-query immediately before checkout.
            val item = billing.products(listOf(id), type).single { it.productId == id }
            val offer = requireNotNull(item.offer())
            check(offer.first == price) { "Price changed" }
            val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(item)
            offer.second?.let { product.setOfferToken(it) }
            val params = BillingFlowParams.newBuilder().setObfuscatedAccountId(account)
                .setProductDetailsParamsList(listOf(product.build())).build()
            val activity = requireNotNull(foreground.value)
            check(!activity.isFinishing && !activity.isDestroyed)
            billing.launchBillingFlow(activity, params).ensureSuccess()
        }

    suspend fun disconnect(): Unit = withContext(Dispatchers.Main.immediate) {
        emit = null
        connecting.withLock {
            client?.endConnection()
            client = null
        }
    }
}

import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { MapPin, SearchX, ShoppingBag } from 'lucide-react';
import { appConfig } from '../lib/config.js';
import { getUserFriendlyErrorMessage } from '../lib/errors.js';
import { useAsync } from '../hooks/useAsync.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useCart } from '../context/CartContext.jsx';
import { useFeedback } from '../context/FeedbackContext.jsx';
import { MAX_CART_QTY } from '../features/cart/guestCartStorage.js';
import { QuantityControl } from '../features/cart/QuantityControl.jsx';
import { getProductBySlug } from '../features/products/productService.js';
import { ProductGallery } from '../features/products/ProductGallery.jsx';
import { VariantSelector } from '../features/products/VariantSelector.jsx';
import { Button, EmptyState, ErrorState, LoadingState } from '../components/ui/index.js';

function pickInitialVariant(product) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  if (variants.length === 0) return null;

  // Prefer backend defaultVariantId if in stock
  if (product.defaultVariantId) {
    const def = variants.find((v) => v.id === product.defaultVariantId);
    if (def && def.inStock) return def;
  }
  // Otherwise first available in-stock variant
  const firstInStock = variants.find((v) => v.inStock);
  if (firstInStock) return firstInStock;

  // Fall back to first variant so price/out-of-stock state stays visible
  return variants[0];
}

export function ProductDetailPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [selectedVariantId, setSelectedVariantId] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [addError, setAddError] = useState('');
  const { isAuthenticated, isInitializing } = useAuth();
  const { addItem, isVariantMutating } = useCart();
  const { notify } = useFeedback();

  const productState = useAsync(
    (signal) => getProductBySlug(slug, signal).then((r) => r.data),
    [slug]
  );

  const product = productState.data;

  useEffect(() => {
    setSelectedVariantId(null);
    setQuantity(1);
    setAddError('');
  }, [slug]);

  const selectedVariant = useMemo(() => {
    if (!product) return null;
    const variants = Array.isArray(product.variants) ? product.variants : [];
    if (selectedVariantId) {
      const match = variants.find((v) => v.id === selectedVariantId);
      if (match) return match;
    }
    return pickInitialVariant(product);
  }, [product, selectedVariantId]);

  const handleSelectVariant = (variant) => {
    setSelectedVariantId(variant?.id || null);
    setQuantity(1);
    setAddError('');
  };

  const maxAddQty = selectedVariant?.inStock
    ? Math.min(selectedVariant.availableQuantity, MAX_CART_QTY)
    : 0;
  const isAdding = selectedVariant ? isVariantMutating(selectedVariant.id) : false;

  const handleAddToCart = async () => {
    if (!selectedVariant || !selectedVariant.inStock || isAdding) return;
    if (!isAuthenticated) {
      navigate('/login', {
        state: { from: `${location.pathname}${location.search}` },
      });
      return;
    }
    setAddError('');
    try {
      const res = await addItem({
        variantId: selectedVariant.id,
        quantity,
        availableQuantity: selectedVariant.availableQuantity,
      });
      if (!res?.ignored) {
        notify(`Added ${quantity} × ${product.name} to your bag.`, { tone: 'success' });
      }
    } catch (err) {
      const msg = getUserFriendlyErrorMessage(err, 'Could not add this item to your bag.');
      setAddError(msg);
      notify(msg, { tone: 'error' });
    }
  };

  const galleryImages = useMemo(() => {
    if (!product) return [];
    const variantImages = Array.isArray(selectedVariant?.images) ? selectedVariant.images : [];
    const parentImages = Array.isArray(product.images) ? product.images : [];
    return variantImages.length > 0 ? variantImages : parentImages;
  }, [product, selectedVariant]);

  if (productState.loading) {
    return (
      <div className="store-container py-16">
        <LoadingState message="Loading product details..." />
      </div>
    );
  }

  if (productState.error) {
    const isNotFound = /not found/i.test(productState.error);
    return (
      <div className="store-container py-16">
        {isNotFound ? (
          <EmptyState
            icon={SearchX}
            title="Product unavailable"
            description="This product may be inactive, archived, or no longer carried in our store."
          />
        ) : (
          <ErrorState
            title="Unable to load product"
            message={productState.error}
            onRetry={productState.reload}
          />
        )}
        <div className="mt-6 flex justify-center">
          <Link to="/products" className="text-sm font-medium text-accent hover:underline">
            Browse all products
          </Link>
        </div>
      </div>
    );
  }

  if (!product) return null;

  const attributeEntries = Object.entries(product.attributes || {}).filter(
    ([, value]) => value !== null && value !== undefined && String(value).trim() !== ''
  );

  return (
    <div className="store-container py-8 sm:py-12">
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="mb-6 text-xs text-ink-muted">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link to="/" className="hover:text-accent">
              Home
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link to="/products" className="hover:text-accent">
              Products
            </Link>
          </li>
          {product.category?.slug ? (
            <>
              <li aria-hidden="true">/</li>
              <li>
                <Link
                  to={`/products?category=${encodeURIComponent(product.category.slug)}`}
                  className="hover:text-accent"
                >
                  {product.category.name}
                </Link>
              </li>
            </>
          ) : null}
          <li aria-hidden="true">/</li>
          <li className="text-ink" aria-current="page">
            {product.name}
          </li>
        </ol>
      </nav>

      <div className="grid gap-10 lg:grid-cols-2 lg:gap-12">
        <ProductGallery images={galleryImages} productName={product.name} />

        <div className="space-y-6">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {product.brand?.slug ? (
                <Link
                  to={`/products?brand=${encodeURIComponent(product.brand.slug)}`}
                  className="font-semibold uppercase tracking-wider text-accent hover:underline"
                >
                  {product.brand.name}
                </Link>
              ) : null}
              {product.category?.slug ? (
                <span className="text-ink-muted">
                  &middot;{' '}
                  <Link
                    to={`/products?category=${encodeURIComponent(product.category.slug)}`}
                    className="hover:text-accent hover:underline"
                  >
                    {product.category.name}
                  </Link>
                </span>
              ) : null}
            </div>

            <h1 className="mt-2 font-display text-3xl font-semibold text-ink sm:text-4xl">
              {product.name}
            </h1>
          </div>

          <VariantSelector
            product={product}
            selectedVariant={selectedVariant}
            onSelectVariant={handleSelectVariant}
          />

          {/* Quantity & Add to Cart */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <QuantityControl
                value={quantity}
                onChange={setQuantity}
                min={1}
                max={maxAddQty}
                disabled={!selectedVariant?.inStock || isAdding}
                label="Quantity"
              />
              <Button
                className="flex-1 sm:min-w-[200px]"
                size="lg"
                onClick={handleAddToCart}
                loading={isAdding}
                disabled={!selectedVariant || !selectedVariant.inStock}
              >
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                {selectedVariant?.inStock
                  ? isAuthenticated
                    ? 'Add to Bag'
                    : 'Sign In to Add to Bag'
                  : 'Out of Stock'}
              </Button>
            </div>
            {!isInitializing && !isAuthenticated ? (
              <p className="text-xs text-ink-muted">
                Browse freely —{' '}
                <Link
                  to="/login"
                  state={{ from: `${location.pathname}${location.search}` }}
                  className="font-medium text-accent underline underline-offset-2"
                >
                  sign in
                </Link>{' '}
                to add items to your bag and place orders.
              </p>
            ) : null}
            {addError ? (
              <p role="alert" className="text-xs text-danger">
                {addError}
              </p>
            ) : null}
          </div>

          <div className="flex items-start gap-2.5 rounded-md border border-border bg-surface p-4 text-sm text-ink-muted">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
            <span>{appConfig.pickupLabel}</span>
          </div>

          <div className="border-t border-border pt-6">
            <h2 className="font-display text-2xl font-semibold text-ink">Description</h2>
            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink-muted">
              {product.description}
            </p>
          </div>

          {attributeEntries.length > 0 ? (
            <div className="border-t border-border pt-6">
              <h2 className="font-display text-2xl font-semibold text-ink">Details</h2>
              <dl className="mt-3 divide-y divide-border rounded-md border border-border bg-surface">
                {attributeEntries.map(([key, value]) => (
                  <div key={key} className="grid grid-cols-3 gap-4 px-4 py-3 text-sm">
                    <dt className="font-medium capitalize text-ink">{key}</dt>
                    <dd className="col-span-2 text-ink-muted">
                      {Array.isArray(value) ? value.join(', ') : String(value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

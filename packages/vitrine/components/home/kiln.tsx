import styles from "./kiln.module.css";

// Kiln, the sample app the story's visuals show as "your app": a small
// ceramics shop, with products and orders, so a database of its own makes
// sense. Each task's copy shows that task's change (see DESIGN.md):
// - dark: US-13, the whole shop in a dark theme;
// - stock: US-14, what's left in stock on the products;
// - winter: US-12, a winter collection in the hero;
// - sale and sage: other tasks' changes, seen in the wall of copies.
// Everything is sized in container units, so a copy reads the same at any
// width. It is decorative: the copy around it says what it shows.

export type KilnVariant = "base" | "dark" | "stock" | "winter" | "sale" | "sage";

type Glaze = "ash" | "celadon" | "ember" | "tide" | "snow" | "night";
type Piece = "bowl" | "cup" | "vase" | "plate";

type Product = {
  name: string;
  price: string;
  piece: Piece;
  glaze: Glaze;
  backdrop: "sand" | "sage" | "clay" | "mist";
  stock?: "low" | "out";
};

const products: Product[] = [
  { name: "Ash bowl", price: "$38", piece: "bowl", glaze: "ash", backdrop: "sand", stock: "low" },
  { name: "Celadon cup", price: "$24", piece: "cup", glaze: "celadon", backdrop: "sage" },
  { name: "Ember vase", price: "$56", piece: "vase", glaze: "ember", backdrop: "clay", stock: "out" },
  { name: "Tide plate", price: "$32", piece: "plate", glaze: "tide", backdrop: "mist" },
];

export function KilnApp({
  className,
  variant = "base",
}: {
  className?: string;
  variant?: KilnVariant;
}) {
  const winter = variant === "winter";
  const sale = variant === "sale";
  return (
    <div className={[styles.container, className].filter(Boolean).join(" ")} aria-hidden="true">
      <div className={styles.app} data-variant={variant}>
        <header className={styles.nav}>
          <span className={styles.logo}>
            <span className={styles.logoMark} />
            Kiln
          </span>
          <span className={styles.links}>
            <span>Shop</span>
            <span>Journal</span>
            <span>About</span>
          </span>
          <span className={styles.cart}>Cart · 2</span>
        </header>

        <section className={styles.hero}>
          <div className={styles.heroCopy}>
            <p className={styles.heroKicker}>{winter ? "New this week" : sale ? "This weekend only" : "Studio pottery"}</p>
            <p className={styles.heroTitle}>
              {winter
                ? "The winter glazes are here."
                : sale
                  ? "20% off every glaze."
                  : "Glazed by hand, fired in small batches."}
            </p>
            <span className={styles.heroButton}>{winter ? "Shop winter" : sale ? "Shop the sale" : "Shop the collection"}</span>
          </div>
          <div className={styles.heroPhoto} data-backdrop={winter ? "night" : sale ? "ember" : "sand"}>
            <Ceramic piece={winter ? "vase" : "bowl"} glaze={winter ? "snow" : sale ? "ash" : "ember"} big />
            {winter ? <Ceramic piece="cup" glaze="tide" side /> : <Ceramic piece="cup" glaze="celadon" side />}
          </div>
        </section>

        <section className={styles.grid}>
          {products.map((product) => (
            <div key={product.name} className={styles.product} data-stock={variant === "stock" ? product.stock : undefined}>
              <div className={styles.photo} data-backdrop={product.backdrop}>
                <Ceramic piece={product.piece} glaze={product.glaze} />
                {variant === "stock" && product.stock ? (
                  <span className={styles.badge} data-stock={product.stock}>
                    {product.stock === "low" ? "Only 3 left" : "Sold out"}
                  </span>
                ) : null}
              </div>
              <span className={styles.productName}>{product.name}</span>
              <span className={styles.productPrice}>{product.price}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

function Ceramic({
  big = false,
  glaze,
  piece,
  side = false,
}: {
  big?: boolean;
  glaze: Glaze;
  piece: Piece;
  side?: boolean;
}) {
  return (
    <span
      className={styles.piece}
      data-piece={piece}
      data-glaze={glaze}
      data-size={big ? "big" : side ? "side" : undefined}
    >
      <span className={styles.shadow} />
      <span className={styles.body} />
    </span>
  );
}

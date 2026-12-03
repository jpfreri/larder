// Food storage rules shared by the server and the page.
// The page loads this file as a classic script. The server runs the same file.
(function (root) {
  const AREAS = ["fridge", "pantry", "freezer"];
  const AREA_LABEL = { fridge: "Fridge", pantry: "Pantry", freezer: "Freezer" };
  const BADGE = { fridge: "🧊 Fridge", pantry: "🥫 Pantry", freezer: "❄️ Freezer" };

  const CATEGORIES = [
    { id: "meat", label: "Fresh meat, poultry, fish", areas: ["fridge", "freezer"], default: "fridge", freezerDays: 90, life: 2 },
    { id: "frozen", label: "Frozen foods", areas: ["freezer"], default: "freezer", freezerDays: 0, life: 180 },
    { id: "dairy", label: "Dairy and eggs", areas: ["fridge"], default: "fridge", freezerDays: 60, life: 7 },
    { id: "coldProduce", label: "Fresh produce (keep cold)", areas: ["fridge"], default: "fridge", freezerDays: 60, life: 5 },
    { id: "pantryProduce", label: "Countertop produce", areas: ["pantry"], default: "pantry", freezerDays: 0, life: 21 },
    { id: "bread", label: "Bread and baked goods", areas: ["pantry", "freezer"], default: "pantry", freezerDays: 30, life: 5 },
    { id: "deli", label: "Deli, leftovers, and fresh pasta", areas: ["fridge", "freezer"], default: "fridge", freezerDays: 60, life: 3 },
    { id: "dry", label: "Canned and dry goods", areas: ["pantry"], default: "pantry", freezerDays: 0, life: 365 },
    { id: "condiment", label: "Condiments", areas: ["pantry"], openedAreas: ["fridge"], default: "pantry", openedDefault: "fridge", freezerDays: 0, life: 180 },
    { id: "coldDrink", label: "Drinks that need cold", areas: ["pantry", "fridge"], openedAreas: ["fridge"], default: "pantry", openedDefault: "fridge", freezerDays: 0, life: 7 },
    { id: "other", label: "Other", areas: ["fridge", "pantry", "freezer"], default: "pantry", freezerDays: 30, life: 14, flag: "check storage" },
  ];

  const KEYWORDS = [
    ["ice cream", "frozen"],
    ["frozen meal", "frozen"],
    ["frozen veg", "frozen"],
    ["frozen vegetable", "frozen"],
    ["frozen peas", "frozen"],
    ["frozen", "frozen"],
    ["chicken breast", "meat"],
    ["ground beef", "meat"],
    ["chicken", "meat"],
    ["turkey", "meat"],
    ["beef", "meat"],
    ["steak", "meat"],
    ["pork", "meat"],
    ["bacon", "meat"],
    ["sausage", "meat"],
    ["ham", "meat"],
    ["lamb", "meat"],
    ["salmon", "meat"],
    ["shrimp", "meat"],
    ["seafood", "meat"],
    ["cod", "meat"],
    ["tilapia", "meat"],
    ["fish", "meat"],
    ["canned tuna", "dry"],
    ["tuna", "meat"],
    ["almond milk", "coldDrink"],
    ["oat milk", "coldDrink"],
    ["soy milk", "coldDrink"],
    ["milk", "dairy"],
    ["cheddar", "dairy"],
    ["cheese", "dairy"],
    ["yogurt", "dairy"],
    ["butter", "dairy"],
    ["eggs", "dairy"],
    ["egg", "dairy"],
    ["cream", "dairy"],
    ["leafy green", "coldProduce"],
    ["bell pepper", "coldProduce"],
    ["spinach", "coldProduce"],
    ["lettuce", "coldProduce"],
    ["kale", "coldProduce"],
    ["berries", "coldProduce"],
    ["berry", "coldProduce"],
    ["strawberry", "coldProduce"],
    ["blueberry", "coldProduce"],
    ["broccoli", "coldProduce"],
    ["carrot", "coldProduce"],
    ["cilantro", "coldProduce"],
    ["parsley", "coldProduce"],
    ["basil", "coldProduce"],
    ["herb", "coldProduce"],
    ["peas", "coldProduce"],
    ["winter squash", "pantryProduce"],
    ["sweet potato", "pantryProduce"],
    ["potato", "pantryProduce"],
    ["onion", "pantryProduce"],
    ["garlic", "pantryProduce"],
    ["banana", "pantryProduce"],
    ["tomato", "pantryProduce"],
    ["avocado", "pantryProduce"],
    ["squash", "pantryProduce"],
    ["fresh pasta", "deli"],
    ["leftovers", "deli"],
    ["leftover", "deli"],
    ["tofu", "deli"],
    ["deli", "deli"],
    ["hummus", "deli"],
    ["olive oil", "dry"],
    ["black beans", "dry"],
    ["canned", "dry"],
    ["rice", "dry"],
    ["pasta", "dry"],
    ["flour", "dry"],
    ["sugar", "dry"],
    ["cereal", "dry"],
    ["beans", "dry"],
    ["bean", "dry"],
    ["peanut", "dry"],
    ["almond", "dry"],
    ["spice", "dry"],
    ["spices", "dry"],
    ["oil", "dry"],
    ["chips", "dry"],
    ["cracker", "dry"],
    ["snack", "dry"],
    ["soda", "dry"],
    ["bread", "bread"],
    ["bagel", "bread"],
    ["tortilla", "bread"],
    ["muffin", "bread"],
    ["croissant", "bread"],
    ["bun", "bread"],
    ["ketchup", "condiment"],
    ["mayonnaise", "condiment"],
    ["mayo", "condiment"],
    ["mustard", "condiment"],
    ["soy sauce", "condiment"],
    ["jam", "condiment"],
    ["jelly", "condiment"],
    ["juice", "coldDrink"],
    ["lemonade", "coldDrink"],
  ];

  const TAG_RULES = [
    [/frozen|ice-creams?|ice-cream/, "frozen"],
    [/canned|tinned/, "dry"],
    [/potatoes|onions|garlics|bananas|tomatoes|avocados/, "pantryProduce"],
    [/breads?|viennoiseries/, "bread"],
    [/condiments|ketchups|mayonnaises|jams|mustards/, "condiment"],
    [/juices|plant-milks|plant-based-beverages|non-dairy/, "coldDrink"],
    [/meats|poultr|fishes|seafood|shellfish/, "meat"],
    [/dairies|cheeses|yogurts|butters|milks|eggs/, "dairy"],
    [/pastas|rices|cereals|flours|snacks|chips|legumes/, "dry"],
    [/vegetables|fruits|berries|leafy|herbs/, "coldProduce"],
  ];

  const LIFE = [
    ["milk", 7],
    ["egg", 21],
    ["chicken", 2],
    ["rice", 365],
    ["bread", 5],
    ["ketchup", 90],
  ];

  function normName(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function singularize(word) {
    if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
    if (word.length > 4 && word.endsWith("oes")) return word.slice(0, -2);
    if (/(ses|shes|ches|xes)$/.test(word)) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
    return word;
  }

  function tokensOf(name) {
    return normName(name).split(" ").filter(Boolean).map(singularize);
  }

  function keywordHit(name, phrase) {
    const hay = tokensOf(name);
    const needle = tokensOf(phrase);
    if (!needle.length || hay.length < needle.length) return false;
    for (let i = 0; i <= hay.length - needle.length; i++) {
      if (needle.every((word, j) => hay[i + j] === word)) return true;
    }
    return false;
  }

  const ORDERED = KEYWORDS.slice().sort((a, b) => tokensOf(b[0]).length - tokensOf(a[0]).length || b[0].length - a[0].length);

  function categoryFromName(name) {
    for (const [phrase, id] of ORDERED) if (keywordHit(name, phrase)) return id;
    return null;
  }

  function categoryFromTags(tags) {
    const blob = (Array.isArray(tags) ? tags : []).join(" ").toLowerCase();
    if (!blob.trim()) return null;
    for (const [re, id] of TAG_RULES) if (re.test(blob)) return id;
    return null;
  }

  function byId(id) {
    return CATEGORIES.find((cat) => cat.id === id) || CATEGORIES[CATEGORIES.length - 1];
  }

  function pretty(name) {
    const raw = String(name || "This food").trim() || "This food";
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  function areaLabel(location) {
    return AREA_LABEL[location] || "kitchen";
  }

  function lifeFor(name, cat) {
    for (const [phrase, days] of LIFE) if (keywordHit(name, phrase)) return days;
    return cat.life;
  }

  function areasFor(cat, name, opened) {
    if (opened && cat.openedAreas) return cat.openedAreas.slice();
    if (cat.id === "dairy" && (keywordHit(name, "butter") || keywordHit(name, "cheese") || keywordHit(name, "cheddar"))) return ["fridge", "freezer"];
    return cat.areas.slice();
  }

  function hintFor(name, cat, areas, opened) {
    const label = pretty(name);
    if (cat.flag) return "Check storage. Any area is allowed.";
    if (opened && areas.length === 1 && areas[0] === "fridge") return label + " must be kept cold once opened.";
    if (areas.length === 1 && areas[0] === "freezer") return label + " stays in the Freezer.";
    if (areas.length === 1 && areas[0] === "fridge") return label + " must be kept cold.";
    if (areas.length === 1 && areas[0] === "pantry") return label + " belongs in the Pantry.";
    return "";
  }

  function describe(name, options) {
    const opts = options || {};
    const opened = !!opts.opened;
    let category = opts.category;
    let source = "chosen";
    if (!CATEGORIES.some((cat) => cat.id === category)) {
      const fromTags = categoryFromTags(opts.tags || opts.categories_tags);
      if (fromTags) {
        category = fromTags;
        source = "tags";
      } else {
        const fromName = categoryFromName(name);
        category = fromName || "other";
        source = fromName ? "name" : "unknown";
      }
    }
    const cat = byId(category);
    const areas = areasFor(cat, name, opened);
    const preferred = opened && cat.openedDefault ? cat.openedDefault : cat.default;
    const location = areas.includes(preferred) ? preferred : areas[0];
    const freezerDays = areas.includes("freezer") && cat.id !== "frozen" ? cat.freezerDays || 0 : 0;
    return {
      category: cat.id,
      label: cat.label,
      areas,
      location,
      flag: cat.flag || "",
      life: lifeFor(name, cat),
      freezerDays,
      hint: hintFor(name, cat, areas, opened),
      source,
      opened,
    };
  }

  function storageMessage(name, location) {
    return pretty(name) + " can't be stored in the " + areaLabel(location) + ".";
  }

  function isoDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  function addDays(iso, days, now) {
    const base = typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso)
      ? new Date(iso + "T00:00:00")
      : new Date((now || new Date()).getFullYear(), (now || new Date()).getMonth(), (now || new Date()).getDate());
    base.setDate(base.getDate() + (Number(days) || 0));
    return isoDate(base);
  }

  function today(now) {
    const d = now || new Date();
    return isoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
  }

  function withFreezerMove(previous, next, now) {
    const item = Object.assign({}, next);
    if (!previous || previous.location === "freezer" || item.location !== "freezer") return item;
    const info = describe(item.name || previous.name, { opened: item.opened, category: item.category, tags: item.categories_tags });
    if (!info.freezerDays) return item;
    item.expires = addDays(item.expires || previous.expires, info.freezerDays, now);
    item.storageTag = "frozen on " + today(now);
    return item;
  }

  function useByPlan(name, options, now) {
    const opts = options || {};
    const info = describe(name, opts);
    const frozen = opts.location === "freezer" && info.areas.indexOf("freezer") !== -1;
    const days = frozen ? (Number(info.life) || 0) + (Number(info.freezerDays) || 0) : (Number(info.life) || 0);
    const date = addDays(null, days, now);
    const hint = "Suggested use-by date: about " + days + " " + (days === 1 ? "day" : "days") + " from today.";
    return { days, date, hint, category: info.category };
  }

  function boughtSummary(counts) {
    const order = [["fridge", "Fridge"], ["pantry", "Pantry"], ["freezer", "Freezer"]];
    const parts = [];
    for (const [key, label] of order) if (counts && counts[key]) parts.push(counts[key] + " to " + label);
    return parts.length ? "Added " + parts.join(", ") + "." : "Nothing was ready to add.";
  }

  root.StorageRules = {
    AREAS,
    AREA_LABEL,
    BADGE,
    CATEGORIES,
    describe,
    storageMessage,
    addDays,
    today,
    withFreezerMove,
    useByPlan,
    boughtSummary,
    normName,
    categoryFromTags,
    categoryFromName,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

// Source: net.minecraft.world.food.FoodProperties (26.2)
//         net.minecraft.world.food.FoodConstants (saturationByModifier)
//         net.minecraft.world.item.component.Consumable
//
// items.json stores food as the string "nutrition:saturation" (saturation is the
// already-computed value, i.e. FoodConstants.saturationByModifier(nutrition, mod)).

export class FoodProperties {
  readonly nutrition: number;
  readonly saturation: number;
  readonly canAlwaysEat: boolean;
  /** Consumable.consumeTicks() = consume_seconds * 20 (default 1.6 s = 32). */
  readonly consumeTicks: number;
  /** Consumable.animation == ItemUseAnimation.DRINK (no bite particles, drink pitch). */
  readonly drink: boolean;

  constructor(nutrition: number, saturation: number, canAlwaysEat = false,
    consumeTicks = 32, drink = false) {
    this.nutrition = nutrition;
    this.saturation = saturation;
    this.canAlwaysEat = canAlwaysEat;
    this.consumeTicks = consumeTicks;
    this.drink = drink;
  }

  /** FoodConstants.saturationByModifier(nutrition, modifier) = nutrition * modifier * 2. */
  static fromModifier(nutrition: number, saturationModifier: number, canAlwaysEat = false): FoodProperties {
    return new FoodProperties(nutrition, nutrition * saturationModifier * 2, canAlwaysEat);
  }

  /**
   * 26.2 item components with can_always_eat=true (FoodProperties codec field
   * "can_always_eat", Foods.java: CHORUS_FRUIT/GOLDEN_APPLE/ENCHANTED_GOLDEN_APPLE/
   * HONEY_BOTTLE/SUSPICIOUS_STEW all call alwaysEdible()). The items.json `food`
   * string only carries "nutrition:saturation", so the set is listed here against
   * the vanilla component data.
   */
  static readonly CAN_ALWAYS_EAT: ReadonlySet<string> = new Set([
    'chorus_fruit', 'golden_apple', 'enchanted_golden_apple', 'honey_bottle', 'suspicious_stew',
  ]);

  /**
   * 26.2 Consumable overrides (Consumables.java): the items.json food string has no
   * consume_seconds/animation, so the non-default consumable components are listed here
   * (everything else uses the 1.6 s EAT default with consume particles).
   */
  static readonly CONSUMABLE_OVERRIDES: Readonly<Record<string, { ticks: number; drink?: boolean }>> = {
    dried_kelp: { ticks: 16 },                       // Consumables.java:22 (0.8 s)
    honey_bottle: { ticks: 40, drink: true },        // Consumables.java:16-20 (2.0 s DRINK, no particles)
  };

  /** Parse the items.json `food` field ("4:2.4"). */
  static parse(raw: string, name = ''): FoodProperties | null {
    if (!raw) return null;
    const i = raw.indexOf(':');
    if (i < 0) return new FoodProperties(Number(raw) || 0, 0);
    const nutrition = Number(raw.slice(0, i)) || 0;
    const saturation = Number(raw.slice(i + 1)) || 0;
    const override = FoodProperties.CONSUMABLE_OVERRIDES[name];
    return new FoodProperties(nutrition, saturation, FoodProperties.CAN_ALWAYS_EAT.has(name),
      override ? override.ticks : 32, override ? override.drink ?? false : false);
  }
}

/** Port of net.minecraft.world.food.Foods / FoodItem-style helpers. */
export class FoodItem {
  readonly properties: FoodProperties;

  constructor(properties: FoodProperties) {
    this.properties = properties;
  }

  get nutrition(): number { return this.properties.nutrition; }
  get saturation(): number { return this.properties.saturation; }
  get canAlwaysEat(): boolean { return this.properties.canAlwaysEat; }

  /** Vanilla FoodData.eat(FoodProperties): add(nutrition, saturation). */
  static nutritionOf(item: { food: FoodProperties | null }): number {
    return item.food ? item.food.nutrition : 0;
  }
}

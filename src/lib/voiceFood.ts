// lib/voiceFood.ts
// Разбор фразы «на обед тарелка плова, салат ачичук и стакан чая» в список
// продуктов с граммами. Работает на телефоне, без ИИ и интернета.
//
// Порядок: слова -> элементы (количество, приём пищи, продукты) -> деление
// подряд идущих слов на продукты по названиям каталога -> граммы по привычным
// порциям из карточек.

import { catalogQuery } from "@/lib/catalog/catalogDb";
import { onCatalogChanged } from "@/lib/catalog/catalogEvents";
import { loadCustomFoods } from "@/lib/customFoods";
import { loadProductDetails, type ProductDetail } from "@/lib/productDetail";
import { getCatalogProductsByIds, getSlug, type CatalogProduct } from "@/lib/productsIndex";
import { getRecentSlugs } from "@/lib/recentProducts";

export type VoiceMeal = "breakfast" | "lunch" | "dinner" | "snacks";

type Unit =
  | "g" | "glass" | "cup" | "bowl" | "plate" | "serving" | "tbsp" | "tsp" | "slice"
  | "piece" | "handful" | "pack" | "can" | "bottle" | "pinch" | "clove" | "scoop" | "ladle" | "bar";

type Amount = { n: number; unit?: Unit; size: number };

export type SpokenItem = {
  /** продукты по убыванию соответствия; первый — выбранный */
  ids: number[];
  amount: Amount | null;
  meal: VoiceMeal | null;
  /** «чай С сахаром»: добавка, а не отдельная порция */
  extra: boolean;
};
export type SpokenResult = {
  items: SpokenItem[];
  unknown: string[];
  waterMl: number;
  /** вчера / сегодня / завтра */
  dayShift: -1 | 0 | 1;
};

// ---------------------------------------------------------------------------
// Слова
// ---------------------------------------------------------------------------
const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е");
const words = (list: string) => new Set(list.split(" "));

const RU_ENDINGS =
  /(?:ыми|ими|ого|его|ому|ему|ами|ями|ая|яя|ую|юю|ое|ее|ые|ие|ый|ий|ой|ей|ым|им|ом|ем|ых|их|ов|ев|ах|ях|ам|ям|ою|ею|ию|ия|ии)$/;

/** Формы, которые общие правила не сводят к одной основе, и уменьшительные. */
const SAME_WORD: Record<string, string> = {
  чаем: "чай", чаек: "чай", чайку: "чай", чайок: "чай", яиц: "яйца", яичко: "яйцо", яички: "яйца", яичка: "яйца",
  кофеек: "кофе", кофейку: "кофе", хлебушек: "хлеб", хлебушка: "хлеб", супчик: "суп", супчика: "суп", супа: "суп",
  салатик: "салат", салатика: "салат", сосисочка: "сосиска", сосисочки: "сосиска", колбаска: "колбаса", колбаски: "колбаса",
  колбаску: "колбаса", водичка: "вода", водички: "вода", водичку: "вода", водой: "вода", молочко: "молоко", творожок: "творог",
  творожка: "творог", кефирчик: "кефир", огурчик: "огурец", огурчика: "огурец", огурчики: "огурец", помидорчик: "помидор",
  помидорки: "помидор", помидорка: "помидор", картошечка: "картошка", картошечки: "картошка", яблочко: "яблоко", сырок: "сырок",
  лепешечка: "лепешка", котлетка: "котлета", котлетки: "котлета", котлетку: "котлета", курочка: "курица", курочки: "курица",
  курочку: "курица", рыбка: "рыба", рыбки: "рыба", рыбку: "рыба", кашка: "каша", кашки: "каша", кашку: "каша", блинчика: "блинчик",
  самбуса: "самса", самбусы: "самса", самбусу: "самса", сомса: "самса", сомсу: "самса", шурбо: "шурпа", шурбу: "шурпа",
  палов: "плов", паловом: "плов", палав: "плов", палава: "плов", палаву: "плов", чучвары: "чучвара", аччик: "ачичук", аччичук: "ачичук", ачик: "ачичук",
  морковка: "морковь", морковку: "морковь", морковки: "морковь", авокадо: "авокадо", какао: "какао", кофе: "кофе",
  дыни: "дыня", сою: "соя", eggs: "egg", potatoes: "potato", tomatoes: "tomato", berries: "berry", cherries: "cherry",
  strawberries: "strawberry", blueberries: "blueberry", raspberries: "raspberry", cookies: "cookie", fries: "fries", leaves: "leaf",
};

/** Грубая основа слова: одинаково для фразы и для названий каталога. */
function stem(raw: string): string {
  const w = SAME_WORD[raw] ?? raw;
  if (/^[a-z]/.test(w)) return w.length > 3 ? w.replace(/(?<=[^s])s$/, "").replace(/(?<=(?:ch|sh|x))e$/, "") : w;
  let s = w;
  const long = s.replace(RU_ENDINGS, "");
  if (long.length >= 3) s = long;
  if (s === w && w.length >= 3) s = w.replace(/[ьъаяоеуюыий]$/, "");
  // Беглая гласная: огурец — огурца, сливок — сливки, яблок — яблоко
  return s.length >= 4 ? s.replace(/[ео](?=[бвгджзклмнпрстфхцчшщ]ь?$)/, "") : s;
}

// ---------------------------------------------------------------------------
// Словари
// ---------------------------------------------------------------------------
const NUMBERS: Record<string, number> = {
  ноль: 0, один: 1, одна: 1, одно: 1, одну: 1, одного: 1, одной: 1, два: 2, две: 2, двух: 2, двумя: 2, пара: 2, пару: 2, парочку: 2,
  три: 3, трех: 3, тремя: 3, несколько: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, десяток: 10,
  одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16, семнадцать: 17,
  восемнадцать: 18, девятнадцать: 19, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70,
  восемьдесят: 80, девяносто: 90, сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500, шестьсот: 600,
  семьсот: 700, восемьсот: 800, девятьсот: 900, тысяча: 1000, полтора: 1.5, полторы: 1.5, пол: 0.5, половина: 0.5,
  половину: 0.5, половинка: 0.5, половинку: 0.5, четверть: 0.25, четвертинку: 0.25,
  a: 1, an: 1, one: 1, two: 2, couple: 2, three: 3, several: 3, few: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80,
  ninety: 90, hundred: 100, half: 0.5, quarter: 0.25,
};

const UNIT_LIST: [Unit, number, string][] = [
  ["g", 1, "г гр грамм грамма граммов граммы мл миллилитр миллилитра миллилитров g gr gram grams ml milliliter milliliters millilitres"],
  ["g", 1000, "кг кило килограмм килограмма килограммов л литр литра литров kg kilo kilogram kilograms l liter liters litre litres"],
  ["glass", 1, "стакан стакана стаканов стаканы стаканом стаканчик стаканчика glass glasses"],
  ["cup", 1, "чашка чашки чашку чашек чашечка чашечку чашечки кружка кружку кружки кружек cup cups mug mugs"],
  ["bowl", 1, "пиала пиалу пиалы пиалка пиалку миска миску миски мисок мисочка мисочку косушка косушку каса касу касы bowl bowls"],
  ["plate", 1, "тарелка тарелку тарелки тарелок тарелочка тарелочку тарелочки plate plates"],
  ["serving", 1, "порция порцию порции порций порцийка порцийку serving servings portion portions"],
  ["tbsp", 1, "ложка ложку ложки ложек ложечка ложечку ложечки ложками ложкой tablespoon tablespoons tbsp spoon spoons spoonful"],
  ["tsp", 1, "teaspoon teaspoons tsp"],
  ["slice", 1, "кусок куска куски кусков кусочек кусочка кусочки кусочков ломтик ломтика ломтики ломтиков ломоть ломтя долька дольки дольку долек slice slices piece pieces"],
  ["piece", 1, "штука штуки штуку штук штучка штучки штучку шт pcs"],
  ["handful", 1, "горсть горсти горстей горстка горстку горстки handful handfuls"],
  ["pack", 1, "пачка пачку пачки пачек упаковка упаковку упаковки пакетик пакетика pack packs packet"],
  ["can", 1, "банка банку банки банок баночка баночку баночки баночек can cans"],
  ["bottle", 1, "бутылка бутылку бутылки бутылок бутылочка бутылочку bottle bottles"],
  ["pinch", 1, "щепотка щепотку щепотки pinch"],
  ["clove", 1, "зубчик зубчика зубчиков зубок clove cloves"],
  ["scoop", 1, "шарик шарика шарики шариков scoop scoops"],
  ["ladle", 1, "половник половника черпак черпака ladle ladles"],
  ["bar", 1, "плитка плитку плитки bar"],
];
const UNITS = new Map(UNIT_LIST.flatMap(([unit, k, list]) => list.split(" ").map((w) => [w, { unit, k }] as const)));
const TSP_WORD = /^чайн/;
const TBSP_WORD = /^(?:столов|десертн)/;

const MEALS: [VoiceMeal, RegExp][] = [
  ["breakfast", /^(?:завтрак[а-я]*|позавтрак[а-я]*|утром|breakfast|morning)$/],
  ["lunch", /^(?:обед|обеда|обеде|обедом|обедал[аи]?|пообедал[аи]?|днем|ланч|lunch)$/],
  ["dinner", /^(?:ужин|ужина|ужином|ужинал[аи]?|поужинал[аи]?|вечером|dinner|supper|evening)$/],
  ["snacks", /^(?:перекус[а-я]*|полдник[а-я]*|snack|snacks)$/],
];

const DAY: Record<string, -1 | 0 | 1> = { вчера: -1, сегодня: 0, завтра: 1, yesterday: -1, today: 0, tomorrow: 1 };

const SIZES: [number, RegExp][] = [
  [1.3, /^(?:больш(?:ой|ая|ое|ую|ого|их|ие|им)|огромн[а-я]+|крупн[а-я]+|big|large)$/],
  [0.7, /^(?:маленьк[а-я]+|небольш[а-я]+|мелк[а-я]+|small|little)$/],
  [0.6, /^(?:немного|немножко|чуть|чуток|some)$/],
];

const FILLERS = words(
  "я мы съел съела съели сьел сьела ел ела ели поел поела поели кушал кушала скушал скушала покушал покушала выпил выпила выпили пил пила " +
    "попил попила взял взяла было был была были есть запиши запишите записать добавь добавьте добавить внеси пожалуйста дневник мне меня " +
    "себе где то примерно около приблизительно ну вот это этого эм э мм так сначала целый целую целая целое весь всю полный полную полная " +
    "вкусный вкусная вкусную вкусное горячий горячая горячую горячего свежий свежая свежую свежего свежее свежие обычный обычная обычную обычного " +
    "простой средний средняя среднюю среднего домашний домашняя домашнюю домашнего домашние штучек очень сам сама один-единственный " +
    "i we ate eaten eat had have drank drink drunk please add log record my me the was were about around approximately just also fresh hot " +
    "homemade medium whole full nice of"
);
/** После них продукт начинается заново */
const BREAKS = words("и еще потом затем также тоже плюс а после and then plus also with с со без");
const LINKS = words("и с со из на в во к по под для или and with in on or of for at as");

/**
 * Как люди называют еду -> карточка каталога. Нужны там, где поиск по названию
 * дал бы редкий вариант (слово «чай» есть у десятков продуктов).
 */
const RU_NAMES: Record<string, string> = {
  "чай": "black-tea", "черный чай": "black-tea", "зеленый чай": "green-tea", "чай с молоком": "tea-hot-with-milk", "ширчай": "tea-hot-with-milk",
  "травяной чай": "tea-hot-herbal", "кофе": "coffee", "латте": "coffee-latte", "капучино": "coffee-cappuccino", "эспрессо": "coffee-espresso",
  "хлеб": "bread-white", "белый хлеб": "bread-white", "черный хлеб": "bread-rye", "ржаной хлеб": "bread-rye", "батон": "bread-white", "лаваш": "bread-pita",
  "лепешка": "non-flatbread", "нон": "non-flatbread", "яйцо": "eggs", "вареное яйцо": "egg-whole-boiled-or-poached",
  "яйцо вкрутую": "egg-whole-boiled-or-poached", "яйцо всмятку": "egg-whole-boiled-or-poached",
  "яичница": "egg-whole-fried-with-oil", "глазунья": "egg-whole-fried-with-oil", "жареное яйцо": "egg-whole-fried-with-oil",
  "омлет": "egg-omelet-or-scrambled-egg-ns-as-to-fat", "яичница болтунья": "egg-omelet-or-scrambled-egg-ns-as-to-fat",
  "рис": "rice", "гречка": "buckwheat-groats", "гречневая каша": "buckwheat-groats", "гречка с мясом": "buckwheat-with-beef",
  "овсянка": "oatmeal-regular-or-quick-made-with-milk-no-added-fat", "овсяная каша": "oatmeal-regular-or-quick-made-with-milk-no-added-fat",
  "каша": "oatmeal-regular-or-quick-made-with-milk-no-added-fat", "манка": "semolina-porridge-milk", "манная каша": "semolina-porridge-milk",
  "рисовая каша": "rice-porridge-milk", "пшенка": "millet-porridge-milk", "пшенная каша": "millet-porridge-milk", "перловка": "barley-groats",
  "макароны": "pasta-cooked", "паста": "pasta-cooked", "спагетти": "pasta-cooked", "вермишель": "noodles-cooked", "лапша": "noodles-cooked",
  "картошка": "potatoes", "картофель": "potatoes", "вареная картошка": "potatoes", "жареная картошка": "fried-potato-onion",
  "пюре": "potato-mashed-nfs", "картофельное пюре": "potato-mashed-nfs", "картошка фри": "potato-french-fries-nfs", "фри": "potato-french-fries-nfs",
  "чипсы": "potato-chips-nfs", "курица": "chicken", "вареная курица": "chicken-ns-as-to-part-stewed-skin-not-eaten",
  "куриная грудка": "chicken-breast-stewed-skin-not-eaten", "куриное филе": "chicken-breast-stewed-skin-not-eaten",
  "говядина": "lean-beef", "мясо": "lean-beef", "баранина": "mutton", "индейка": "turkey", "свинина": "pork-nfs", "рыба": "fish-nfs",
  "жареная рыба": "fish-nfs", "колбаса": "sausage-nfs", "вареная колбаса": "bologna", "сосиска": "hot-dog-nfs", "сарделька": "hot-dog-nfs",
  "котлета": "homemade-kotleta", "шашлык": "shashlik-lamb", "фарш": "beef-ground", "суп": "soup-nfs", "куриный суп": "soup-chicken-noodle", "борщ": "borsch-beef",
  "щи": "shchi-cabbage-soup", "лапша с курицей": "soup-chicken-noodle", "салат": "cucumber-tomato-salad-oil", "овощной салат": "cucumber-tomato-salad-oil",
  "салат из огурцов и помидоров": "cucumber-tomato-salad-oil", "оливье": "olivier-salad", "творог": "cottage-cheese", "молоко": "milk", "кефир": "kefir",
  "йогурт": "yogurt", "сметана": "sour-cream", "сыр": "cheese", "масло": "butter", "сливочное масло": "butter", "подсолнечное масло": "sunflower-oil",
  "растительное масло": "sunflower-oil", "оливковое масло": "olive-oil", "мороженое": "ice-cream-nfs", "сахар": "sugar-nfs", "мед": "honey",
  "варенье": "jam", "джем": "jam", "майонез": "mayonnaise-regular", "кетчуп": "ketchup", "печенье": "cookie-nfs", "конфета": "chocolate-candy",
  "шоколад": "dark-chocolate", "молочный шоколад": "chocolate-candy", "торт": "cake-or-cupcake-nfs", "пирожное": "cake-or-cupcake-nfs", "блины": "blini",
  "блинчик": "blini", "панкейк": "pancakes-nfs", "булочка": "roll-egg-bread", "круассан": "croissant", "пицца": "pizza-cheese-from-restaurant-or-fast-food-ns-as-to-type-of-crust",
  "гамбургер": "hamburger-nfs", "бургер": "hamburger-nfs", "чизбургер": "cheeseburger-nfs", "хот дог": "hot-dog-sandwich-nfs-on-white-bun", "шаурма": "gyro-sandwich",
  "шаверма": "gyro-sandwich", "донер": "gyro-sandwich", "бутерброд": "bread-white", "сэндвич": "sandwich-nfs", "кола": "soft-drink-cola", "кока кола": "soft-drink-cola",
  "пепси": "soft-drink-cola", "газировка": "soft-drink-cola", "кола зеро": "soft-drink-cola-diet", "кола без сахара": "soft-drink-cola-diet",
  "лимонад": "lemonade-fruit-flavored-drink", "сок": "apple-juice-100", "яблочный сок": "apple-juice-100", "апельсиновый сок": "orange-juice-100-nfs",
  "томатный сок": "tomato-juice-100", "виноградный сок": "grape-juice-100", "компот": "dried-fruit-compote", "пиво": "beer", "вино": "wine", "яблоко": "apples",
  "банан": "bananas", "груша": "pear", "апельсин": "oranges", "мандарин": "tangerine", "виноград": "grapes", "арбуз": "watermelon", "вишня": "cherries-raw", "черешня": "cherries-raw",
  "слива": "plum-raw", "клубника": "strawberries", "помидор": "tomatoes", "огурец": "cucumber", "соленый огурец": "pickles-nfs", "соленые огурцы": "pickles-nfs",
  "капуста": "cabbage", "квашеная капуста": "sauerkraut", "морковь": "carrot", "лук": "onions", "зелень": "parsley", "орехи": "nuts-nfs", "семечки": "sunflower-seeds",
  "фасоль": "beans", "горох": "green-peas", "кукуруза": "corn", "чечевица": "lentils", "нут": "chickpeas", "пельмени": "pelmeni-meat", "вареники": "vareniki-potato",
  "плов": "plov-lamb", "ош": "plov-lamb", "манты": "manti-meat", "самса": "samsa-meat", "пирожок": "pirozhok-potato", "изюм": "raisins", "печень": "beef-liver", "гранат": "pomegranate",
  "салат винегрет": "vinegret", "суп борщ": "borsch-beef", "суп шурпа": "shurpa", "суп лагман": "lagman", "суп мастава": "mastava", "протеиновый коктейль": "nutritional-powder-mix-protein-nfs",
  "протеин": "nutritional-powder-mix-protein-nfs", "катык": "yogurt", "чакка": "cottage-cheese", "оши плов": "plov-lamb", "какао": "hot-chocolate-cocoa-nfs", "горячий шоколад": "hot-chocolate-cocoa-nfs", "черный шоколад": "dark-chocolate", "горький шоколад": "dark-chocolate",
  "пломбир": "ice-cream-vanilla", "мороженое пломбир": "ice-cream-vanilla", "селедка": "fish-herring", "каймак": "sour-cream", "сало": "lard", "греческий йогурт": "yogurt-greek-whole-milk-plain",
  "овощи": "vegetables-stew-type-cooked-no-added-fat", "жаркое": "zharkoe", "гуляш": "goulash-home", "тефтели": "tefteli", "запеканка": "cottage-cheese-casserole", "сгущенка": "condensed-milk",
  "курага": "dried-apricots", "огурцы": "cucumber", "горошек": "green-peas", "редиска": "radish", "икра кабачковая": "zucchini-spread", "омлет с сыром": "egg-omelet-or-scrambled-egg-ns-as-to-fat",
 "хлопья": "cereal-corn-flakes-plain", "сухари": "crackers-nfs", "крекер": "crackers-nfs", "зефир": "candy-marshmallow", "пахлава": "baklava", "халва": "halva",
};
const EN_NAMES: Record<string, string> = {
  tea: "black-tea", "black tea": "black-tea", "green tea": "green-tea", "tea with milk": "tea-hot-with-milk", coffee: "coffee", latte: "coffee-latte",
  bread: "bread-white", toast: "bread-white", egg: "eggs", "boiled egg": "egg-whole-boiled-or-poached", "fried egg": "egg-whole-fried-with-oil",
  omelet: "egg-omelet-or-scrambled-egg-ns-as-to-fat", omelette: "egg-omelet-or-scrambled-egg-ns-as-to-fat", "scrambled egg": "egg-omelet-or-scrambled-egg-ns-as-to-fat",
  rice: "rice", buckwheat: "buckwheat-groats", oatmeal: "oatmeal-regular-or-quick-made-with-milk-no-added-fat", porridge: "oatmeal-regular-or-quick-made-with-milk-no-added-fat",
  pasta: "pasta-cooked", spaghetti: "pasta-cooked", noodles: "noodles-cooked", potato: "potatoes", "mashed potato": "potato-mashed-nfs", fries: "potato-french-fries-nfs",
  "french fries": "potato-french-fries-nfs", chips: "potato-chips-nfs", chicken: "chicken", "chicken breast": "chicken-breast-stewed-skin-not-eaten",
  beef: "lean-beef", steak: "lean-beef", lamb: "mutton", turkey: "turkey", pork: "pork-nfs", fish: "fish-nfs", sausage: "sausage-nfs", soup: "soup-nfs", borscht: "borsch-beef",
  "chicken soup": "soup-chicken-noodle", salad: "cucumber-tomato-salad-oil", milk: "milk", yogurt: "yogurt", cheese: "cheese", butter: "butter", "olive oil": "olive-oil", sugar: "sugar-nfs", honey: "honey", jam: "jam",
  cookie: "cookie-nfs", candy: "candy-nfs", chocolate: "dark-chocolate", cake: "cake-or-cupcake-nfs", pancake: "pancakes-nfs", pizza: "pizza-cheese-from-restaurant-or-fast-food-ns-as-to-type-of-crust",
  burger: "hamburger-nfs", hamburger: "hamburger-nfs", sandwich: "sandwich-nfs", coke: "soft-drink-cola", cola: "soft-drink-cola", juice: "apple-juice-100", "orange juice": "orange-juice-100-nfs",
  "apple juice": "apple-juice-100", beer: "beer", wine: "wine", apple: "apples", banana: "bananas", orange: "oranges", grapes: "grapes", tomato: "tomatoes", cucumber: "cucumber", nuts: "nuts-nfs", beans: "beans",
  "ice cream": "ice-cream-nfs", "greek yogurt": "yogurt-greek-whole-milk-plain", "hot dog": "hot-dog-sandwich-nfs-on-white-bun", cocoa: "hot-chocolate-cocoa-nfs", "hot chocolate": "hot-chocolate-cocoa-nfs", vegetables: "vegetables-stew-type-cooked-no-added-fat", plov: "plov-lamb", pilaf: "plov-lamb", manti: "manti-meat", samsa: "samsa-meat",
};
const WATER = words("вод минералк water");

/** Сколько кладут как добавку: «чай с сахаром», «кофе с молоком», «хлеб с маслом». */
const EXTRA_GRAMS: Record<string, number> = {
  "sugar-nfs": 10, honey: 10, lemon: 10, milk: 30, butter: 10, "sour-cream": 20, "mayonnaise-regular": 15, jam: 15,
  cheese: 25, "sunflower-oil": 10, "olive-oil": 10, ketchup: 15, "cream-light": 20, parsley: 5, "sausage-nfs": 30, ham: 30, onions: 20,
};

// ---------------------------------------------------------------------------
// Указатель названий
// ---------------------------------------------------------------------------
type Name = { id: number; slug: string; order: number; head: string; main: string[]; side: string[]; all: Set<string>; exact: Set<string> };
export type NameIndex = {
  names: Name[];
  byStem: Map<string, number[]>;
  bySlug: Map<string, number>;
  known: Map<string, number>;
  spoken: Map<string, number[]>;
};

const splitWords = (s: string) => norm(s).match(/[a-zа-я]+/g) ?? [];

/** Основы слов; «без сахара» склеивается, чтобы не путать с «сахар». */
function stems(list: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    if ((list[i] === "без" || list[i] === "no" || list[i] === "without") && list[i + 1]) out.push(`-${stem(list[++i])}`);
    else if (!LINKS.has(list[i])) out.push(stem(list[i]));
  }
  return out;
}

/** Порядок слов не важен: «жареная рыба» и «рыба жареная» — одно и то же. */
const spokenKey = (list: string[]) => [...list].sort().join(" ");

export function buildNameIndex(
  rows: { id: number; slug: string; name: string }[],
  locale: string,
  recentSlugs: string[] = []
): NameIndex {
  const names: Name[] = [];
  const byStem = new Map<string, number[]>();
  const bySlug = new Map<string, number>();
  const known = new Map<string, number>();
  const recent = new Set(recentSlugs);
  rows.forEach((r, order) => {
    const brackets = Array.from(r.name.matchAll(/\(([^)]*)\)/g), (m) => m[1]).join(" ");
    const [mainText, ...rest] = r.name.replace(/\([^)]*\)/g, " ").split(",");
    const main = stems(splitWords(mainText));
    const side = stems(splitWords(`${rest.join(" ")} ${brackets}`));
    const all = new Set([...main, ...side]);
    const index = names.length;
    names.push({ id: r.id, slug: r.slug, order: recent.has(r.slug) ? -1 : order, head: main[0] ?? "", main, side, all, exact: new Set(splitWords(r.name)) });
    bySlug.set(r.slug, index);
    all.forEach((s) => {
      const list = byStem.get(s);
      if (list) list.push(index);
      else byStem.set(s, [index]);
      known.set(s, (known.get(s) ?? 0) + 1);
    });
  });
  const spoken = new Map<string, number[]>();
  for (const [phrase, slug] of Object.entries(locale === "ru" ? RU_NAMES : EN_NAMES)) {
    const index = bySlug.get(slug);
    if (index === undefined) continue;
    const key = stems(phrase.split(" "));
    spoken.set(spokenKey(key), [index]);
    key.forEach((s) => known.set(s, (known.get(s) ?? 0) + 1));
  }
  return { names, byStem, bySlug, known, spoken };
}

function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** Слово, которое распознали с ошибкой: ближайшее известное с той же первой буквой. */
function repair(s: string, index: NameIndex): string {
  if (index.known.has(s) || s.startsWith("-") || s.length < 5) return s;
  const max = s.length >= 8 ? 2 : 1;
  let best = s;
  let bestDistance = max + 1;
  index.known.forEach((_, k) => {
    if (k[0] !== s[0] || k.length < 4) return;
    const d = distance(s, k, max);
    if (d < bestDistance) [best, bestDistance] = [k, d];
  });
  return best;
}

/** Состояние продукта в названии почти не отличает его от сказанного. */
const STATE = new Set(
  ("сырой варёный жареный печёный готовый приготовленный свежий сухой натуральный обычный домашний целый " +
    "raw cooked plain fresh regular boiled baked whole").split(" ").map((w) => stem(norm(w)))
);

type Match = { indexes: number[]; score: number };

/** Продукты, в названии которых есть все слова query. */
function findNames(query: string[], hasLink: boolean, index: NameIndex): Match | null {
  const alias = index.spoken.get(spokenKey(query));
  let rarest: number[] | undefined;
  for (const s of query) {
    const list = index.byStem.get(s);
    if (!list) {
      rarest = [];
      break;
    }
    if (!rarest || list.length < rarest.length) rarest = list;
  }
  const scored: { i: number; score: number; good: boolean }[] = [];
  for (const i of rarest ?? []) {
    const n = index.names[i];
    if (!query.every((s) => n.all.has(s))) continue;
    const inMain = query.filter((s) => n.main.includes(s)).length;
    const extraMain = n.main.filter((s) => !query.includes(s));
    const extra = extraMain.reduce((sum, s) => sum + (STATE.has(s) ? 0.4 : 1), 0);
    const side = n.side.filter((s) => !query.includes(s)).length;
    const headHit = query.includes(n.head);
    const coverage = query.length / (query.length + extra);
    const home = n.id > 20000;
    const good =
      query.length === 1
        ? headHit ? coverage >= 0.4 : coverage >= 0.5 || (inMain === 0 && (n.main.length <= 1 || rarest!.length <= 2))
        : headHit && coverage >= (home ? 0.55 : hasLink ? 0.7 : 0.66) && inMain >= query.length - (hasLink ? 0 : 1);
    const local = n.id > 20000 || n.id < 0 ? 3 : 0;
    scored.push({
      i,
      good,
      score: coverage * 10 + (headHit ? 3 : 0) + local + (n.order < 0 ? 5 : 0) + (n.order < 260 ? 1.5 : 0) - side * 0.5 - n.order / 1e4,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const good = scored.filter((s) => s.good);
  if (!alias && good.length === 0) return null;
  // То, что человек добавлял недавно, важнее словаря: «плов» — это его плов
  const recent = good.find((s) => index.names[s.i].order < 0);
  const first = [...(recent && (query.length > 1 || recent.score > 12) ? [recent.i] : []), ...(alias ?? [])];
  const ordered = Array.from(new Set([...first, ...good.map((s) => s.i), ...scored.map((s) => s.i)]));
  return { indexes: ordered.slice(0, 8), score: alias ? 13 : good[0].score };
}

// ---------------------------------------------------------------------------
// Разбор
// ---------------------------------------------------------------------------
type Word = { raw: string; stem: string };
type El =
  | { t: "sep" }
  | { t: "amount"; a: Amount; of: boolean }
  | { t: "food"; words: Word[]; extra: boolean }
  | { t: "meal"; meal: VoiceMeal };

const HALF_PREFIX = /^пол(?=[а-я]{3,})/;

function toTokens(text: string, index: NameIndex): string[] {
  return norm(text)
    .replace(/(\d)[.,](\d)/g, "$1·$2")
    .replace(/½|\b1\/2\b/g, " 0·5 ")
    .replace(/\d+(?:·\d+)?\s*(?:%|процент[а-я]*|percent)/g, " ")
    .replace(/(\d)(?=[a-zа-я])/g, "$1 ")
    .replace(/[.,;:!?\n]+/g, " , ")
    .replace(/[^a-zа-я0-9·,\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      // «полстакана», «поллитра», «полбанана», но не «полба» и не «полоска»
      if (HALF_PREFIX.test(w) && !index.known.has(stem(w)) && NUMBERS[w] === undefined) {
        const rest = w.slice(3);
        if (UNITS.has(rest) || index.known.has(stem(rest))) return ["пол", rest];
      }
      return [w];
    });
}

function toElements(tokens: string[], index: NameIndex): { els: El[]; dayShift: -1 | 0 | 1 } {
  const els: El[] = [];
  let dayShift: -1 | 0 | 1 = 0;
  let size = 1;
  let extra = false;
  const last = () => els[els.length - 1];
  const sep = () => {
    if (els.length && last().t !== "sep") els.push({ t: "sep" });
  };
  const isFoodWord = (i: number) =>
    i < tokens.length && !/^[,\d]/.test(tokens[i]) && !UNITS.has(tokens[i]) && NUMBERS[tokens[i]] === undefined &&
    !MEALS.some(([, re]) => re.test(tokens[i]));

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    if (w === ",") {
      sep();
      extra = false;
      continue;
    }
    if (w in DAY) {
      dayShift = DAY[w] || dayShift;
      continue;
    }
    const meal = MEALS.find(([, re]) => re.test(w))?.[0];
    if (meal) {
      els.push({ t: "meal", meal });
      extra = false;
      continue;
    }
    const sizeHit = SIZES.find(([, re]) => re.test(w));
    if (sizeHit) {
      size *= sizeHit[0];
      continue;
    }

    // Количество: число (возможно из нескольких слов) и/или единица
    let n: number | null = null;
    let j = i;
    for (; j < tokens.length; j++) {
      const value = /^\d/.test(tokens[j]) ? Number(tokens[j].replace("·", ".")) : NUMBERS[tokens[j]];
      if (value === undefined) {
        if (n !== null && tokens[j] === "с" && /^половин/.test(tokens[j + 1] ?? "")) {
          n += 0.5;
          j++;
          continue;
        }
        break;
      }
      if (n === null) n = value;
      else if (n >= 1 && value >= 100 && n < 10) n *= value; // two hundred
      else if (n >= 20 && value < n) n += value; // сто пятьдесят
      else if (n === 0.5 && value === 1) continue; // half a
      else if (value === 0.5 && n === 1) n = 0.5; // a half
      else if (n === 1 && value > 1) n = value; // a couple
      else break;
    }
    // Размер может стоять между числом и единицей: «две большие тарелки»
    while (n !== null && j < tokens.length && SIZES.some(([, re]) => re.test(tokens[j]))) {
      size *= SIZES.find(([, re]) => re.test(tokens[j]))![0];
      j++;
    }
    let unit: Unit | undefined;
    let k = 1;
    const spoon = TSP_WORD.test(tokens[j] ?? "") ? "tsp" : TBSP_WORD.test(tokens[j] ?? "") ? "tbsp" : null;
    if (spoon && UNITS.get(tokens[j + 1] ?? "")?.unit === "tbsp") {
      unit = spoon;
      j += 2;
    } else if (UNITS.has(tokens[j] ?? "") && !(n === null && tokens[j].length <= 2)) {
      ({ unit, k } = UNITS.get(tokens[j])!);
      j++;
      if (unit === "tbsp" && TSP_WORD.test(tokens[j] ?? "")) {
        unit = "tsp";
        j++;
      } else if (unit === "tbsp" && TBSP_WORD.test(tokens[j] ?? "")) j++;
    }
    if (n !== null || unit) {
      els.push({ t: "amount", a: { n: (n ?? 1) * k, unit, size }, of: tokens[j] === "of" });
      size = 1;
      i = j - 1;
      continue;
    }

    if (FILLERS.has(w)) continue;
    const prev = last();
    const run = prev?.t === "food" ? prev : null;
    if (LINKS.has(w) || BREAKS.has(w) || w === "without") {
      // Связка внутри названия остаётся, в начале и конце — просто граница
      if (run && isFoodWord(i + 1)) run.words.push({ raw: w, stem: "" });
      else if (BREAKS.has(w)) sep();
      extra = w === "с" || w === "со" || w === "with";
      continue;
    }
    const word = { raw: w, stem: repair(stem(w), index) };
    if (size !== 1) {
      els.push({ t: "amount", a: { n: 1, size }, of: true });
      size = 1;
      els.push({ t: "food", words: [word], extra });
    } else if (run) run.words.push(word);
    else els.push({ t: "food", words: [word], extra });
    extra = false;
  }
  return { els, dayShift };
}

type Food = { indexes: number[]; water: boolean; words: Word[]; extra: boolean };
type Piece = Food | { unknown: string };

/** Делит подряд идущие слова на продукты: «плов салат ачичук чай» — это три. */
function splitRun(run: Word[], firstExtra: boolean, index: NameIndex): Piece[] {
  type Step = { value: number; pieces: Piece[] };
  const best: (Step | null)[] = [{ value: 0, pieces: [] }, ...run.map(() => null)];
  const put = (at: number, value: number, pieces: Piece[]) => {
    if (!best[at] || value > best[at]!.value) best[at] = { value, pieces };
  };
  // «хлеб с колбасой и сыром»: сыр — тоже добавка
  const isExtra = (from: number, before: Piece[], slug: string) => {
    if (from === 0) return firstExtra;
    const link = run[from - 1].raw;
    const prev = before[before.length - 1];
    return ["с", "со", "with"].includes(link) || ((link === "и" || link === "and") && !!prev && "extra" in prev && prev.extra && slug in EXTRA_GRAMS);
  };

  for (let from = 0; from < run.length; from++) {
    const base = best[from];
    if (!base) continue;
    const first = run[from];
    if (!first.stem) {
      // «чай без сахара»: сахара не было
      const none = first.raw === "без" || first.raw === "without";
      put(from + (none && run[from + 1]?.stem ? 2 : 1), base.value, base.pieces);
      continue;
    }
    if (WATER.has(first.stem)) {
      put(from + 1, base.value + 14, [...base.pieces, { indexes: [], water: true, words: [first], extra: false }]);
    }
    for (let to = from + 1; to <= Math.min(run.length, from + 7); to++) {
      const part = run.slice(from, to);
      if (!part[part.length - 1].stem) continue;
      const query: string[] = [];
      let links = 0;
      let and = false;
      for (let i = 0; i < part.length; i++) {
        if (part[i].stem) query.push(part[i - 1]?.raw === "без" || part[i - 1]?.raw === "without" ? `-${part[i].stem}` : part[i].stem);
        else {
          links++;
          if (part[i].raw === "и" || part[i].raw === "and") and = true;
        }
      }
      const found = findNames(query, links > 0, index);
      if (!found) continue;
      // Прилагательное само по себе — не продукт: «чёрный» ещё не «чёрный чай»
      if (part.length === 1 && ADJECTIVE.test(first.raw) && !index.spoken.has(first.stem) && index.names[found.indexes[0]].main.length > 1) continue;
      // Два продукта через «и» склеиваем, только если такое блюдо есть почти дословно
      if (and && !index.spoken.has(spokenKey(query)) && found.score < 12) continue;
      put(to, base.value + query.length * 10 + (query.length - 1) * 4 + found.score / 10, [
        ...base.pieces,
        { indexes: found.indexes, water: false, words: part, extra: isExtra(from, base.pieces, index.names[found.indexes[0]].slug) },
      ]);
    }
    put(from + 1, base.value - 6, [...base.pieces, { unknown: first.raw }]);
  }
  return best[run.length]?.pieces ?? [];
}

const ADJECTIVE = /^[а-я]{3,}(?:ый|ий|ой|ая|яя|ое|ее|ую|юю|ого|его|ых|их|ые|ие)$/;
const NOT_FOOD = /(?:ый|ий|ой|ая|яя|ое|ее|ую|юю|ого|его|ых|их|ые|ие|ал|ил|ел|ала|ила|ела|али|или|ели|ed|ing)$/;

export function parseSpoken(text: string, index: NameIndex): SpokenResult {
  const { els, dayShift } = toElements(toTokens(text, index), index);
  const items: SpokenItem[] = [];
  const unknown: string[] = [];
  let waterMl = 0;

  const foods: { food: Food; amount: Amount | null; order: number }[] = [];
  const meals: { meal: VoiceMeal; order: number }[] = [];
  let pending: Amount | null = null;
  let previous: { food: Food; amount: Amount | null; order: number } | null = null;

  els.forEach((el, i) => {
    if (el.t === "meal") {
      meals.push({ meal: el.meal, order: i });
      previous = null;
    } else if (el.t === "sep") {
      previous = null;
    } else if (el.t === "amount") {
      const next = els[i + 1];
      const canFollow = previous !== null && previous.amount === null;
      if (next?.t !== "food") {
        // «плов 300 грамм», «яйца две штуки»
        // «сырники со сметаной три штуки» — это про сырники
        const main = previous?.food.extra ? foods.filter((f) => !f.food.extra && !f.food.water).pop() : null;
        if (main && main.amount === null && el.a.unit !== "tbsp" && el.a.unit !== "tsp") main.amount = el.a;
        else if (canFollow) previous!.amount = el.a;
        else pending = el.a;
      } else if (canFollow && !el.of && el.a.unit) {
        // «плов 300 грамм чай стакан»: после количества слово в начальной форме —
        // значит, оно не управляется количеством («стакан чая»)
        const firstWord = next.words.find((w) => w.stem);
        const found = firstWord ? findNames([firstWord.stem], false, index) : null;
        const nominative = found ? index.names[found.indexes[0]].exact.has(firstWord!.raw) : false;
        if (nominative) previous!.amount = el.a;
        else pending = el.a;
      } else pending = el.a;
    } else {
      const pieces = splitRun(el.words, el.extra, index);
      let lost: string[] = [];
      const flush = () => {
        if (lost.length) unknown.push(lost.join(" "));
        lost = [];
      };
      for (const p of pieces) {
        if ("unknown" in p) {
          if (!NOT_FOOD.test(p.unknown) && p.unknown.length > 2) lost.push(p.unknown);
          continue;
        }
        flush();
        const entry = { food: p, amount: pending, order: i };
        pending = null;
        foods.push(entry);
        previous = entry;
      }
      if (lost.length) {
        flush();
        pending = null;
      }
    }
  });

  // Приём пищи: «на завтрак яйца, на обед плов» или «плов на обед, чай на ужин»
  const after = meals.length > 0 && foods.length > 0 && foods[0].order < meals[0].order && meals.length > 1;
  // «яичница из двух яиц»: яйца — это количество, а не второе блюдо
  const slugOf = (f: Food) => (f.water ? "" : index.names[f.indexes[0]].slug);
  for (let i = foods.length - 1; i > 0; i--) {
    const dish = foods[i - 1];
    if (slugOf(foods[i].food) === "eggs" && foods[i].amount && /^egg-(?:whole-fried|omelet)/.test(slugOf(dish.food)) && !dish.amount) {
      dish.amount = foods[i].amount;
      foods.splice(i, 1);
    }
  }
  for (const { food, amount, order } of foods) {
    if (food.water) {
      waterMl += Math.round((amount?.unit === "g" ? amount.n : (amount?.n ?? 1) * (amount?.unit === "bottle" ? 500 : 250)) * (amount?.size ?? 1));
      continue;
    }
    const meal =
      meals.length === 0
        ? null
        : meals.length === 1
          ? meals[0].meal
          : (after
              ? meals.find((m) => m.order > order) ?? meals[meals.length - 1]
              : [...meals].reverse().find((m) => m.order < order) ?? meals[0]
            ).meal;
    items.push({ ids: food.indexes.map((x) => index.names[x].id), amount, meal, extra: food.extra });
  }
  return { items, unknown, waterMl, dayShift };
}

// ---------------------------------------------------------------------------
// Граммы
// ---------------------------------------------------------------------------
type Serving = { ru: string; en: string; g: number };

const SERVING_KIND: [Unit, RegExp][] = [
  ["glass", /стакан/], ["cup", /чашк/], ["plate", /тарелк/], ["serving", /порци/], ["tbsp", /ст\. ложк/], ["tsp", /ч\. ложк/],
  ["slice", /ломт|ломо|кусоч|полоск|долька/], ["handful", /горсть/], ["pack", /пачк/], ["can", /баночк/], ["pinch", /щепотк/], ["clove", /зубчик/],
  ["piece", /шт\.|яйцо|початок|гроздь/],
];

/** Порция карточки -> сколько граммов в одной единице. */
function servingUnits(servings: Serving[]): Map<Unit | "half", number> {
  const out = new Map<Unit | "half", number>();
  for (const s of servings) {
    if (/половин/.test(s.ru)) out.set("half", s.g);
    const kind = SERVING_KIND.find(([, re]) => re.test(s.ru))?.[0];
    if (kind && !out.has(kind)) out.set(kind, s.g / (Number(s.ru.match(/^\d+/)?.[0]) || 1));
  }
  return out;
}

const DEFAULT_GRAMS: Record<Exclude<Unit, "g">, number> = {
  glass: 250, cup: 250, bowl: 300, plate: 300, serving: 200, tbsp: 15, tsp: 5, slice: 50, piece: 100, handful: 30,
  pack: 180, can: 330, bottle: 500, pinch: 1, clove: 4, scoop: 60, ladle: 120, bar: 90,
};

/** Обычная порция продукта, у которого в карточке порций нет. */
function usualPortion(name: string, category: string): number {
  const s = `${name} ${category}`.toLowerCase();
  if (/dressing|sauce|mayonnaise|ketchup|mustard|syrup|spread/.test(s)) return 15;
  if (/\boil\b|butter|margarine|sugar/.test(s)) return 10;
  if (/juice|drink|beer|cola|coffee|tea\b|milk|kefir/.test(s)) return 250;
  if (/\bwine\b/.test(s)) return 150;
  if (/vodka|whiskey|brandy|liquor/.test(s)) return 50;
  if (/powder/.test(s)) return 30;
  if (/soup|broth|stew/.test(s)) return 300;
  if (/candy|cookie|cracker|chocolate|chips|nuts|seeds|dried|raisin/.test(s)) return 30;
  if (/sandwich|burger|pizza|burrito|pasta|noodle|rice|porridge|cereal, cooked|salad|potato/.test(s)) return 180;
  if (/^egg/.test(s)) return 55;
  if (/bread|roll|cake|pie|pastry/.test(s)) return 60;
  return 100;
}

function toGrams(a: Amount | null, detail: ProductDetail | null, slug: string, extra: boolean): number {
  const units = servingUnits(detail?.servings ?? []);
  const name = detail?.name ?? "";
  const one = detail?.servings?.length ? units.get("piece") ?? firstServing(detail.servings) : usualPortion(name, detail?.category ?? "");
  let g: number;
  if (!a && /^egg-(?:whole-fried|omelet)/.test(slug)) g = 110; // обычно из двух яиц
  else if (!a) g = extra && EXTRA_GRAMS[slug] ? EXTRA_GRAMS[slug] : detail?.servings?.[0]?.g ?? one;
  else if (a.unit === "g") g = a.n;
  else if (!a.unit) g = a.n === 0.5 && units.has("half") ? units.get("half")! : a.n * one;
  else {
    const same: Partial<Record<Unit, Unit[]>> = {
      glass: ["glass", "cup"], cup: ["cup", "glass"], bowl: ["plate", "serving"], plate: ["plate", "serving"],
      serving: ["serving", "plate"], slice: ["slice", "piece"], piece: ["piece", "slice", "clove"], tbsp: ["tbsp"], tsp: ["tsp"],
    };
    const kinds = same[a.unit] ?? [a.unit];
    let perUnit = kinds.map((k) => units.get(k)).find((v) => v !== undefined);
    if (perUnit === undefined && a.unit === "tbsp" && units.has("tsp")) perUnit = units.get("tsp")! * 3;
    if (perUnit === undefined && a.unit === "tsp" && units.has("tbsp")) perUnit = units.get("tbsp")! / 3;
    if (perUnit === undefined && (a.unit === "piece" || a.unit === "serving")) perUnit = one;
    if (perUnit === undefined && a.unit === "slice") perUnit = /pizza|cake|pie|melon/i.test(name) ? 110 : /bread|toast/i.test(name) ? 30 : 50;
    if (perUnit === undefined && (a.unit === "glass" || a.unit === "cup") && !/juice|drink|milk|tea|coffee|kefir|beer|soup|beverage|dairy|water|compote/i.test(`${name} ${detail?.category}`)) perUnit = 160;
    if (perUnit === undefined && a.unit === "can" && !/drink|beer|juice/i.test(name)) perUnit = 150;
    g = a.n * (perUnit ?? DEFAULT_GRAMS[a.unit]);
  }
  g *= a?.size ?? 1;
  return Math.min(3000, Math.max(1, g < 20 || a?.unit === "g" ? Math.round(g) : Math.round(g / 5) * 5));
}
const firstServing = (servings: Serving[]) => servings[0].g / (Number(servings[0].ru.match(/^\d+/)?.[0]) || 1);

// ---------------------------------------------------------------------------
// Всё вместе
// ---------------------------------------------------------------------------
export type VoiceItem = {
  key: string;
  food: CatalogProduct;
  /** Похожие продукты, включая выбранный */
  options: CatalogProduct[];
  grams: number;
  /** Граммы не названы, а взяты по обычной порции */
  estimated: boolean;
  servings: Serving[];
  meal: VoiceMeal | null;
};
export type VoiceResult = Omit<SpokenResult, "items"> & { items: VoiceItem[] };

let indexCache: { locale: string; rows: Promise<{ id: number; slug: string; name: string }[]> } | null = null;
onCatalogChanged(() => {
  indexCache = null;
});

function loadNames(locale: string) {
  if (indexCache?.locale !== locale) {
    // Одной строкой: через мост Capacitor это быстрее тысяч объектов
    const rows = catalogQuery<{ packed: string | null }>(
      `SELECT group_concat(p.sort_order || char(31) || p.id || char(31) || p.slug || char(31) || n.name, char(30)) AS packed
         FROM products p JOIN product_names n ON n.product_id = p.id AND n.locale = ?`,
      [locale === "ru" ? "ru" : "en"]
    ).then(([row]) =>
      (row?.packed ?? "")
        .split("\u001e")
        .map((line) => line.split("\u001f"))
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([, id, slug, name]) => ({ id: Number(id), slug, name }))
    );
    rows.catch(() => {
      indexCache = null;
    });
    indexCache = { locale, rows };
  }
  return indexCache.rows;
}

/** Прогрев, пока человек говорит: названия каталога уже будут в памяти. */
export const warmVoice = (locale: string): void => void loadNames(locale).catch(() => {});

let counter = 0;

async function toItem(food: CatalogProduct, options: CatalogProduct[], spoken: Pick<SpokenItem, "amount" | "meal" | "extra">): Promise<VoiceItem> {
  const slug = getSlug(food.link);
  const detail = (await loadProductDetails("en", [slug])).get(slug) ?? null;
  return {
    key: `v${++counter}`,
    food,
    options,
    grams: toGrams(spoken.amount, detail, slug, spoken.extra),
    estimated: spoken.amount?.unit !== "g",
    servings: detail?.servings ?? [],
    meal: spoken.meal,
  };
}

/** Заменить продукт в строке: количество берётся по его обычной порции. */
export async function replaceFood(item: VoiceItem, food: CatalogProduct): Promise<VoiceItem> {
  const next = await toItem(food, item.options, { amount: null, meal: item.meal, extra: false });
  return { ...next, key: item.key, ...(item.estimated ? {} : { grams: item.grams, estimated: false }) };
}

// Указатель строится заметное на телефоне время — держим его, пока не изменились
// свои блюда, недавние продукты или язык
let builtIndex: { rows: unknown; key: string; index: NameIndex } | null = null;

/** Варианты распознавания от телефона: берём тот, где больше понятной еды. */
export async function understandFood(phrases: string[], locale: string): Promise<VoiceResult & { text: string }> {
  const [rows, custom] = await Promise.all([loadNames(locale), loadCustomFoods(locale)]);
  const recent = getRecentSlugs().slice(0, 25);
  const key = JSON.stringify([locale, custom.map((c) => [c.id, c.name]), recent]);
  if (builtIndex?.rows !== rows || builtIndex.key !== key) {
    const mine = custom.map((c) => ({ id: c.id, slug: getSlug(c.link), name: c.name }));
    builtIndex = { rows, key, index: buildNameIndex([...mine, ...rows], locale, recent) };
  }
  const { index } = builtIndex;
  let text = phrases[0] ?? "";
  let parsed = parseSpoken(text, index);
  const quality = (r: SpokenResult) => r.items.length + (r.waterMl > 0 ? 1 : 0) - r.unknown.length * 1.5;
  for (const other of phrases.slice(1)) {
    const candidate = parseSpoken(other, index);
    if (quality(candidate) > quality(parsed)) [text, parsed] = [other, candidate];
  }

  const products = await getCatalogProductsByIds(locale, parsed.items.flatMap((i) => i.ids));
  custom.forEach((c) => products.set(c.id, c));
  const items = await Promise.all(
    parsed.items.flatMap((spoken) => {
      const options = spoken.ids.flatMap((id) => products.get(id) ?? []);
      return options.length ? [toItem(options[0], options, spoken)] : [];
    })
  );
  return { ...parsed, items, text };
}

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "biztrack-settings";
const LABELS_KEY = "biztrack-labels";

let lang = localStorage.getItem("biztrack-language") || "en";
let selectedType = "income";
let cashChart, categoryChart, reportChart;
let lastData = null, lastRows = [], lastPrev = null;
let editMode = false;
// cloud mode (Supabase accounts): filled in by initCloud()
let cloud = false, sb = null, currentUser = null, profile = null, authMode = "login", recovering = false;
let permissionDenied = false;
const THEME_KEY = "biztrack-theme";
let sortState = { key: "transaction_date", dir: "desc" };
let toastTimer, refreshTimer;
const txCache = new Map();

const localISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = localISO();

/* ============ SETTINGS (stored in the browser) ============ */
const DEFAULTS = {
  businessName: "7MOODY",
  tagline: "SMALL BUSINESS",
  brandMark: "₿",
  currency: "",
  theme: "dark",
  accent: "#5b7cfa",
  expenseColor: "#ffa726",
  widgets: { stats: true, goal: true, charts: true, insights: true, recent: true },
  chartType: { cash: "bar", report: "bar" },
  goal: 0,
  grouping: false,
  categoryIcons: {},
  permissions: { addTransactions: true, editOwn: false, viewAll: true, viewDebts: false, requireApproval: false },
  categories: {
    en: {
      income: ["Sales", "Online sales", "Wholesale", "Commissions", "Subscriptions", "Refunds", "Other income"],
      expense: ["Inventory", "Rent", "Salaries", "Services", "Marketing", "Utilities", "Transport", "Supplies", "Other expense"]
    },
    ar: {
      income: ["مبيعات", "مبيعات أونلاين", "بيع بالجملة", "عمولات", "اشتراكات", "مبالغ مستردة", "إيرادات أخرى"],
      expense: ["بضاعة", "إيجار", "رواتب", "خدمات", "تسويق", "مرافق", "مواصلات", "مستلزمات", "مصروفات أخرى"]
    }
  },
  budgets: [],
  recurring: [],
  recurringApplied: {}
};
/* Built-in categories exist in both languages, so they switch language together with the UI */
const DEFAULT_PAIRS = {
  income: [["Sales", "مبيعات", "🛒"], ["Online sales", "مبيعات أونلاين", "🌐"], ["Wholesale", "بيع بالجملة", "🏬"], ["Commissions", "عمولات", "🤝"],
           ["Subscriptions", "اشتراكات", "🔁"], ["Refunds", "مبالغ مستردة", "↩️"], ["Other income", "إيرادات أخرى", "💰"]],
  expense: [["Inventory", "بضاعة", "📦"], ["Rent", "إيجار", "🏠"], ["Salaries", "رواتب", "👥"], ["Services", "خدمات", "🛠️"], ["Marketing", "تسويق", "📣"],
            ["Utilities", "مرافق", "💡"], ["Transport", "مواصلات", "🚚"], ["Supplies", "مستلزمات", "🧾"], ["Other expense", "مصروفات أخرى", "📌"]]
};
const DEFAULT_LOOKUP = new Map();
Object.entries(DEFAULT_PAIRS).forEach(([type, list]) => list.forEach(([en, ar, icon]) => {
  const info = { type, en, ar, icon };
  DEFAULT_LOOKUP.set(en.toLowerCase(), info); DEFAULT_LOOKUP.set(ar.toLowerCase(), info);
}));
const catInfo = (name) => DEFAULT_LOOKUP.get(String(name ?? "").trim().toLowerCase());
const catLabel = (name) => { const i = catInfo(name); return i ? (lang === "ar" ? i.ar : i.en) : name; };
const catKey = (name) => { const i = catInfo(name); return (i ? i.en : String(name ?? "").trim()).toLowerCase(); };
const catIcon = (name) => settings.categoryIcons?.[catKey(name)] || catInfo(name)?.icon || "🏷️";
function categoryType(name) {
  const n = String(name ?? "").trim().toLowerCase();
  if (!n) return null;
  const i = catInfo(n);
  if (i) return i.type;
  for (const l of ["en", "ar"]) for (const type of ["income", "expense"])
    if ((settings.categories[l][type] || []).some(x => x.trim().toLowerCase() === n)) return type;
  return null;
}

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
// Lists that older versions saved as defaults get replaced by the new defaults; custom lists are kept.
const OLD_DEFAULT_CATS = {
  en: { income: ["Sales", "Services", "Other income"], expense: ["Inventory", "Rent", "Salaries", "Marketing", "Utilities", "Transport", "Supplies", "Other expense"] },
  ar: { income: ["مبيعات", "خدمات", "إيرادات أخرى"], expense: ["بضاعة", "إيجار", "رواتب", "تسويق", "مرافق", "مواصلات", "مستلزمات", "مصروفات أخرى"] }
};
function mergeCategories(base, stored) {
  const out = {};
  for (const l of ["en", "ar"]) {
    out[l] = {};
    for (const type of ["income", "expense"]) {
      const st = stored?.[l]?.[type];
      out[l][type] = Array.isArray(st) && JSON.stringify(st) !== JSON.stringify(OLD_DEFAULT_CATS[l][type]) ? st : base[l][type];
    }
  }
  return out;
}
function normalizeSettings(s = {}) {
  const base = structuredClone(DEFAULTS);
  const c = s.categories || {};
  const legacy = Array.isArray(c.income) ? { en: { income: c.income, expense: c.expense || base.categories.en.expense } } : c;
  return {
    ...base, ...s,
    categories: mergeCategories(base.categories, legacy),
    categoryIcons: { ...base.categoryIcons, ...(s.categoryIcons || {}) },
    permissions: { ...base.permissions, ...(s.permissions || {}) },
    widgets: { ...base.widgets, ...(s.widgets || {}) },
    chartType: { ...base.chartType, ...(s.chartType || {}) },
    budgets: Array.isArray(s.budgets) ? s.budgets : [],
    recurring: Array.isArray(s.recurring) ? s.recurring : [],
    recurringApplied: s.recurringApplied && typeof s.recurringApplied === "object" ? s.recurringApplied : {}
  };
}
let settings = normalizeSettings(readJSON(SETTINGS_KEY, {}));
let labelOverrides = readJSON(LABELS_KEY, {});
const savedTheme = localStorage.getItem(THEME_KEY);
if (savedTheme) settings.theme = savedTheme;
const saveSettings = () => {
  localStorage.setItem(THEME_KEY, settings.theme);
  if (cloud) cloudSetDoc("settings", { settings, labels: labelOverrides });
  else localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
};
const saveLabels = () => {
  if (cloud) cloudSetDoc("settings", { settings, labels: labelOverrides });
  else localStorage.setItem(LABELS_KEY, JSON.stringify(labelOverrides));
};

function shade(hex, p) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v * (1 + p))));
  return "#" + [n >> 16, (n >> 8) & 255, n & 255].map(v => f(v).toString(16).padStart(2, "0")).join("");
}
const palette = () => ({
  blue: settings.accent, green: "#00e676", red: "#ff5252", orange: settings.expenseColor,
  purple: "#9b8afb", cyan: "#54b6c8", pink: "#e15b64"
});
const chartTheme = () => settings.theme === "light"
  ? { grid: "#e3e6ef", tick: "#6b7185", tooltipBg: "#ffffff", tooltipBorder: "#d7dbe8", title: "#1a1d2e", body: "#4a5068" }
  : { grid: "#26263a", tick: "#7a7a92", tooltipBg: "#15151f", tooltipBorder: "#2f2f45", title: "#e8e8f0", body: "#a8b0c2" };

const translations = {
  en: {
    workspace:"WORKSPACE",dashboard:"Dashboard",transactions:"Transactions",reports:"Reports",databaseConnected:"Database connected",overview:"BUSINESS OVERVIEW",exportCsv:"↓ Export CSV",addTransaction:"Add transaction",financialSnapshot:"Financial snapshot",snapshotDesc:"Track your business performance at a glance.",period:"PERIOD",totalIncome:"Total income",totalExpenses:"Total expenses",netProfit:"Net profit",transactionsCount:"Transactions",moneyReceived:"Money received",moneySpent:"Money spent",incomeMinusExpenses:"Income minus expenses",recordedEntries:"Recorded entries",cashFlow:"Cash flow",cashFlowDesc:"Income vs. expenses over time",income:"Income",expenses:"Expenses",expenseBreakdown:"Expense breakdown",expenseBreakdownDesc:"Where your money goes",noExpenseData:"No expense data yet",recentTransactions:"Recent transactions",recentDesc:"Your latest business activity",viewAll:"View all →",date:"DATE",category:"CATEGORY",description:"DESCRIPTION",type:"TYPE",amount:"AMOUNT",actions:"ACTIONS",emptyTransactions:"No transactions yet. Add your first one.",allTransactions:"All transactions",manageTransactions:"Manage, search and filter your income and expenses.",searchPlaceholder:"Search category or description",allTypes:"All types",noMatching:"No matching transactions.",businessReports:"Business reports",reportsDesc:"Understand trends and spending patterns.",monthlyComparison:"Monthly comparison",monthlyComparisonDesc:"Income and expenses for the last six active months",topExpenseCategories:"Top expense categories",topExpenseDesc:"Categories with the highest spending",financialRecord:"FINANCIAL RECORD",cancel:"Cancel",saveTransaction:"Save transaction",editTransaction:"Edit transaction",saved:"Transaction saved successfully.",updated:"Transaction updated successfully.",deleted:"Transaction deleted.",deleteConfirm:"Delete this transaction?",error:"Something went wrong. Please try again.",invalid:"Enter a valid amount, category and date.",optionalNote:"Add a short note (optional)",noDescription:"—",currency:"EGP",incomeLabel:"Income",expenseLabel:"Expense"
  },
  ar: {
    workspace:"مساحة العمل",dashboard:"لوحة التحكم",transactions:"المعاملات",reports:"التقارير",databaseConnected:"قاعدة البيانات متصلة",overview:"نظرة عامة على النشاط",exportCsv:"↓ تصدير CSV",addTransaction:"إضافة معاملة",financialSnapshot:"الملخص المالي",snapshotDesc:"تابع أداء مشروعك في لمحة سريعة.",period:"الفترة",totalIncome:"إجمالي الإيرادات",totalExpenses:"إجمالي المصروفات",netProfit:"صافي الربح",transactionsCount:"عدد المعاملات",moneyReceived:"الأموال المستلمة",moneySpent:"الأموال المنفقة",incomeMinusExpenses:"الإيرادات ناقص المصروفات",recordedEntries:"العمليات المسجلة",cashFlow:"التدفق النقدي",cashFlowDesc:"مقارنة الإيرادات بالمصروفات عبر الزمن",income:"الإيرادات",expenses:"المصروفات",expenseBreakdown:"توزيع المصروفات",expenseBreakdownDesc:"أين تُنفق أموالك",noExpenseData:"لا توجد مصروفات حتى الآن",recentTransactions:"أحدث المعاملات",recentDesc:"آخر نشاط مالي لمشروعك",viewAll:"عرض الكل ←",date:"التاريخ",category:"الفئة",description:"الوصف",type:"النوع",amount:"المبلغ",actions:"الإجراءات",emptyTransactions:"لا توجد معاملات بعد. أضف أول معاملة.",allTransactions:"كل المعاملات",manageTransactions:"إدارة وبحث وتصفية الإيرادات والمصروفات.",searchPlaceholder:"ابحث بالفئة أو الوصف",allTypes:"كل الأنواع",noMatching:"لا توجد معاملات مطابقة.",businessReports:"تقارير المشروع",reportsDesc:"افهم الاتجاهات وأنماط الإنفاق.",monthlyComparison:"المقارنة الشهرية",monthlyComparisonDesc:"الإيرادات والمصروفات خلال آخر ستة أشهر نشطة",topExpenseCategories:"أعلى فئات المصروفات",topExpenseDesc:"الفئات ذات الإنفاق الأعلى",financialRecord:"سجل مالي",cancel:"إلغاء",saveTransaction:"حفظ المعاملة",editTransaction:"تعديل المعاملة",saved:"تم حفظ المعاملة بنجاح.",updated:"تم تحديث المعاملة بنجاح.",deleted:"تم حذف المعاملة.",deleteConfirm:"هل تريد حذف هذه المعاملة؟",error:"حدث خطأ. حاول مرة أخرى.",invalid:"أدخل مبلغًا وفئة وتاريخًا صحيحًا.",optionalNote:"أضف ملاحظة قصيرة (اختياري)",noDescription:"—",currency:"جنيه",incomeLabel:"إيراد",expenseLabel:"مصروف"
  }
};

/* ============ NEW TRANSLATIONS ============ */
Object.assign(translations.en, {
  settings:"Settings", settingsDesc:"Customize your workspace. Everything saves automatically.",
  editTexts:"✎ Edit texts", editModeHint:"Edit mode is on: click any title or label to rename it. Press Enter to save, Esc to exit.",
  identity:"Business identity", identityDesc:"Name and branding shown in the sidebar.",
  businessName:"Business name", tagline:"Tagline", logoMark:"Logo symbol", currencyLabel:"Currency label", currencyHint:"Leave empty to use the default for the current language.",
  appearance:"Appearance", appearanceDesc:"Theme and chart colors.", theme:"Theme", dark:"Dark", light:"Light", accentColor:"Accent color", expenseColor:"Expenses color",
  widgets:"Dashboard widgets", widgetsDesc:"Show or hide sections.", widgetStats:"Summary cards", widgetGoal:"Profit goal", widgetCharts:"Charts", widgetInsights:"Smart insights", widgetRecent:"Recent transactions",
  categoriesTitle:"Categories", categoriesDesc:"Suggestions shown when adding a transaction.", incomeCategories:"Income categories", expenseCategories:"Expense categories", categoriesHint:"Separate with commas.",
  budgetsTitle:"Monthly budgets", budgetsSettingsDesc:"Set a spending limit per expense category.", budgetVsActual:"Budget vs. actual", budgetsDesc:"Monthly spending limits you set in Settings", noBudgets:"No budgets yet. Add some in Settings.", addBudget:"＋ Add budget", budgetCategory:"Category", budgetAmount:"Limit",
  recurringTitle:"Recurring transactions", recurringDesc:"Rent, salaries, subscriptions: add them all to the selected month in one click.", addRecurring:"＋ Add recurring item", applyRecurring:"Add to selected month", recurringApplied:"{n} recurring entries added to {month}.", recurringNone:"Nothing new to add for this month.", dayOfMonth:"Day",
  backup:"Data & backup", backupDesc:"Your settings live in this browser. Back them up here.", exportSettings:"Export settings", importSettings:"Import settings", resetLabels:"Reset renamed texts", resetAll:"Reset everything", resetConfirm:"Reset all settings and renamed texts?", importDone:"Settings imported.", importFail:"Invalid settings file.", labelsReset:"Texts restored to default.",
  goalTitle:"Monthly profit goal", monthlyGoal:"Goal", goalNone:"Set a goal to track your progress.", goalProgress:"{profit} of {goal} {cur} ({pct}%)",
  insights:"Smart insights", insightsDesc:"Quick observations from your numbers", noInsights:"Add a few transactions to see insights here.",
  insTopCat:"{cat} is your biggest expense: {pct}% of all spending.", insMargin:"Profit margin is {pct}% of income.", insLoss:"Expenses exceed income by {amt} {cur} in this period.",
  insIncomeUp:"Income is up {pct}% compared to last month.", insIncomeDown:"Income is down {pct}% compared to last month.", insExpenseUp:"Expenses are up {pct}% compared to last month.", insExpenseDown:"Expenses are down {pct}% compared to last month.", insBudgetOver:"{cat} is over budget by {amt} {cur}.",
  vsLastMonth:"vs last month", undo:"Undo", duplicate:"Duplicate", duplicated:"Transaction duplicated.", restored:"Transaction restored.", edit:"Edit", remove:"Remove",
  chartBar:"Bars", chartLine:"Line", inlineHint:"Tip: click any cell to edit it in place. Click a type badge to switch income/expense.", clickToEdit:"Click to edit", printReport:"Print report", recurringIncome:"Income", recurringExpense:"Expense"
});
Object.assign(translations.ar, {
  settings:"الإعدادات", settingsDesc:"خصّص مساحة عملك. كل شيء يُحفظ تلقائيًا.",
  editTexts:"✎ تعديل النصوص", editModeHint:"وضع التعديل مفعّل: اضغط على أي عنوان أو نص لتغييره. Enter للحفظ و Esc للخروج.",
  identity:"هوية النشاط", identityDesc:"الاسم والشعار الظاهران في الشريط الجانبي.",
  businessName:"اسم النشاط", tagline:"الوصف المختصر", logoMark:"رمز الشعار", currencyLabel:"اسم العملة", currencyHint:"اتركه فارغًا لاستخدام الافتراضي حسب اللغة.",
  appearance:"المظهر", appearanceDesc:"السمة وألوان الرسوم البيانية.", theme:"السمة", dark:"داكنة", light:"فاتحة", accentColor:"اللون الرئيسي", expenseColor:"لون المصروفات",
  widgets:"عناصر لوحة التحكم", widgetsDesc:"أظهر أو أخفِ الأقسام.", widgetStats:"بطاقات الملخص", widgetGoal:"هدف الربح", widgetCharts:"الرسوم البيانية", widgetInsights:"الملاحظات الذكية", widgetRecent:"أحدث المعاملات",
  categoriesTitle:"الفئات", categoriesDesc:"اقتراحات تظهر عند إضافة معاملة.", incomeCategories:"فئات الإيرادات", expenseCategories:"فئات المصروفات", categoriesHint:"افصل بينها بفاصلة.",
  budgetsTitle:"الميزانيات الشهرية", budgetsSettingsDesc:"حدّد حدًا للإنفاق لكل فئة مصروفات.", budgetVsActual:"الميزانية مقابل الفعلي", budgetsDesc:"حدود الإنفاق الشهرية التي حددتها في الإعدادات", noBudgets:"لا توجد ميزانيات بعد. أضف من الإعدادات.", addBudget:"＋ إضافة ميزانية", budgetCategory:"الفئة", budgetAmount:"الحد",
  recurringTitle:"المعاملات المتكررة", recurringDesc:"إيجار، رواتب، اشتراكات: أضفها كلها للشهر المحدد بضغطة واحدة.", addRecurring:"＋ إضافة بند متكرر", applyRecurring:"أضف للشهر المحدد", recurringApplied:"تمت إضافة {n} معاملة متكررة إلى {month}.", recurringNone:"لا يوجد جديد لإضافته في هذا الشهر.", dayOfMonth:"اليوم",
  backup:"البيانات والنسخ الاحتياطي", backupDesc:"إعداداتك محفوظة في هذا المتصفح. خذ نسخة احتياطية من هنا.", exportSettings:"تصدير الإعدادات", importSettings:"استيراد الإعدادات", resetLabels:"استعادة النصوص الأصلية", resetAll:"إعادة ضبط كل شيء", resetConfirm:"إعادة ضبط كل الإعدادات والنصوص المعدّلة؟", importDone:"تم استيراد الإعدادات.", importFail:"ملف إعدادات غير صالح.", labelsReset:"تمت استعادة النصوص الأصلية.",
  goalTitle:"هدف الربح الشهري", monthlyGoal:"الهدف", goalNone:"حدد هدفًا لتتابع تقدمك.", goalProgress:"{profit} من {goal} {cur} ({pct}%)",
  insights:"ملاحظات ذكية", insightsDesc:"ملاحظات سريعة من أرقامك", noInsights:"أضف بعض المعاملات لتظهر الملاحظات هنا.",
  insTopCat:"{cat} هي أكبر مصروفاتك: {pct}% من إجمالي الإنفاق.", insMargin:"هامش الربح {pct}% من الإيرادات.", insLoss:"المصروفات أعلى من الإيرادات بمقدار {amt} {cur} في هذه الفترة.",
  insIncomeUp:"الإيرادات ارتفعت {pct}% مقارنة بالشهر الماضي.", insIncomeDown:"الإيرادات انخفضت {pct}% مقارنة بالشهر الماضي.", insExpenseUp:"المصروفات ارتفعت {pct}% مقارنة بالشهر الماضي.", insExpenseDown:"المصروفات انخفضت {pct}% مقارنة بالشهر الماضي.", insBudgetOver:"{cat} تجاوزت الميزانية بمقدار {amt} {cur}.",
  vsLastMonth:"عن الشهر الماضي", undo:"تراجع", duplicate:"تكرار", duplicated:"تم تكرار المعاملة.", restored:"تمت استعادة المعاملة.", edit:"تعديل", remove:"حذف",
  chartBar:"أعمدة", chartLine:"خطي", inlineHint:"نصيحة: اضغط على أي خلية لتعديلها مباشرة. اضغط على شارة النوع للتبديل بين إيراد/مصروف.", clickToEdit:"اضغط للتعديل", printReport:"طباعة التقرير", recurringIncome:"إيراد", recurringExpense:"مصروف"
});

Object.assign(translations.en, {
  thousandsSep:"Use thousands separator (1,000)", typeMismatch:"Heads up: the server saved this as \"{type}\". Please check the backend.",
  categoriesHint:"Separate with commas. You are editing the list for the current language.",
  insTopIncome:"{cat} brings {pct}% of your income.", insBigExpense:"Largest single expense: {amt} {cur} on {cat}.",
  insDailySpend:"You spend about {amt} {cur} per day.", insProjected:"At this pace, month-end expenses will reach about {amt} {cur}.",
  insSpendRatio:"You have spent {pct}% of your income.", insGoalLeft:"{amt} {cur} left to reach your profit goal.", insGoalDone:"Goal reached! You are {amt} {cur} above target.",
  insBudgetNear:"{cat} has used {pct}% of its budget.",
  rangeToday:"Today", rangeWeek:"This week", rangeMonth:"This month", range30:"Last 30 days", rangeAll:"All time",
  listSummary:"{n} transactions · Income {inc} · Expenses {exp} · Net {net} {cur}", frequent:"Quick pick"
});
Object.assign(translations.ar, {
  thousandsSep:"استخدام فاصل الآلاف (1,000)", typeMismatch:"تنبيه: السيرفر حفظ هذه المعاملة كـ \"{type}\". راجع الباك إند.",
  categoriesHint:"افصل بينها بفاصلة. أنت تعدّل قائمة اللغة الحالية.",
  insTopIncome:"{cat} تمثل {pct}% من إيراداتك.", insBigExpense:"أكبر مصروف منفرد: {amt} {cur} على {cat}.",
  insDailySpend:"متوسط إنفاقك حوالي {amt} {cur} في اليوم.", insProjected:"بهذا المعدل ستصل مصروفات نهاية الشهر إلى حوالي {amt} {cur}.",
  insSpendRatio:"أنفقت {pct}% من إيراداتك.", insGoalLeft:"باقي {amt} {cur} للوصول إلى هدف الربح.", insGoalDone:"تم تحقيق الهدف! أنت أعلى من المستهدف بـ {amt} {cur}.",
  insBudgetNear:"{cat} استهلكت {pct}% من ميزانيتها.",
  rangeToday:"اليوم", rangeWeek:"هذا الأسبوع", rangeMonth:"هذا الشهر", range30:"آخر 30 يوم", rangeAll:"كل الفترات",
  listSummary:"{n} معاملة · الإيرادات {inc} · المصروفات {exp} · الصافي {net} {cur}", frequent:"اختيار سريع"
});

Object.assign(translations.en, {
  dateToday:"Today", dateYesterday:"Yesterday", insToday:"Today so far: income {inc} {cur}, expenses {exp} {cur}.", budgetAlert:"Heads up: {cat} is now {amt} {cur} over budget.",
  debts:"Debts", debtsDesc:"Track money people owe you and money you owe.", debtsFormDesc:"Customers who pay later, suppliers you still owe.",
  owedToMe:"Owed to me", iOwe:"I owe", overdueCount:"Overdue", addDebt:"Add a debt", personName:"Person / company", dueDate:"Due date", debtNote:"Note",
  allDebts:"All", paid:"Paid", pending:"Pending", overdue:"Overdue", noDebts:"No debts here yet.", debtPaidMsg:"Marked as paid.", recordTx:"Record as transaction", debtsCategory:"Debts",
  categoriesHint:"Rename a category and every transaction, budget and recurring item that uses it updates automatically. Removing only hides it from suggestions.",
  newCategory:"New category name", addCategory:"Add", categoryExists:"This category already exists or belongs to the other type.",
  categoryAdded:"Category added.", categoryRemoved:"Removed from suggestions. Existing transactions keep it.", categoryRenamed:"Renamed. {n} transactions updated.",
  localMode:"Saved in this browser", exportSettings:"Export backup", importSettings:"Import backup",
  backupDesc:"Your settings, debts (and transactions when running without a server) live in this browser. Back them up here."
});
Object.assign(translations.ar, {
  dateToday:"اليوم", dateYesterday:"أمس", insToday:"اليوم حتى الآن: إيرادات {inc} {cur}، مصروفات {exp} {cur}.", budgetAlert:"تنبيه: {cat} تجاوزت الميزانية بمقدار {amt} {cur}.",
  debts:"الديون", debtsDesc:"تابع الفلوس اللي لك عند الناس والفلوس اللي عليك.", debtsFormDesc:"عملاء بيدفعوا بعدين، وموردين لسه عليك لهم.",
  owedToMe:"لي عند الناس", iOwe:"عليّ للناس", overdueCount:"متأخرة", addDebt:"إضافة دين", personName:"الاسم / الشركة", dueDate:"تاريخ الاستحقاق", debtNote:"ملاحظة",
  allDebts:"الكل", paid:"مدفوع", pending:"قيد الانتظار", overdue:"متأخر", noDebts:"لا توجد ديون هنا بعد.", debtPaidMsg:"تم التسجيل كمدفوع.", recordTx:"سجّلها كمعاملة", debtsCategory:"ديون",
  categoriesHint:"غيّر اسم فئة وكل معاملة وميزانية وبند متكرر بيستخدمها هيتحدّث تلقائيًا. الحذف بيشيلها من الاقتراحات بس.",
  newCategory:"اسم فئة جديدة", addCategory:"إضافة", categoryExists:"هذه الفئة موجودة بالفعل أو تخص النوع الآخر.",
  categoryAdded:"تمت إضافة الفئة.", categoryRemoved:"تمت الإزالة من الاقتراحات. المعاملات الحالية تحتفظ بها.", categoryRenamed:"تمت إعادة التسمية. تم تحديث {n} معاملة.",
  localMode:"محفوظ في هذا المتصفح", exportSettings:"تصدير نسخة احتياطية", importSettings:"استيراد نسخة احتياطية",
  backupDesc:"إعداداتك وديونك (ومعاملاتك لو بتشتغل بدون سيرفر) محفوظة في هذا المتصفح. خذ نسخة احتياطية من هنا."
});

Object.assign(translations.en, {
  authLogin:"Log in", authRegister:"Create account", authWelcome:"Welcome back", authWelcomeSub:"Sign in to continue to your workspace.",
  registerSub:"Create an account to start recording transactions.", email:"Email", password:"Password", confirmPassword:"Confirm password", fullName:"Full name",
  forgotPassword:"Forgot password?", forgotTitle:"Reset your password", forgotSub:"We will email you a link to choose a new password.", sendReset:"Send reset link",
  newPassword:"Choose a new password", resetSub:"Enter a new password for your account.", savePassword:"Save password", logout:"Log out",
  authFailed:"Login failed. Check your email and password.", emailTaken:"This email is already registered.", emailNotConfirmed:"Please confirm your email first, then log in.",
  tooMany:"Too many attempts. Please wait a minute and try again.", fillAll:"Please fill in all the fields.", passwordShort:"Password must be at least 6 characters.",
  passwordMismatch:"Passwords do not match.", registeredConfirm:"Account created. Check your email to confirm it, then log in.", resetSent:"Reset link sent. Check your email.",
  passwordUpdated:"Password updated. You can log in now.", pendingTitle:"Waiting for approval", pendingSub:"Your account was created but the admin has not activated it yet. Come back later.",
  checkAgain:"Check again", authError:"Cannot start", configError:"The login service could not be loaded. Check your internet connection and the settings in config.js.",
  profileMissing:"Your account is not set up yet. Ask the admin.", roleAdmin:"Admin", roleUser:"User",
  noPermission:"You do not have permission to do this.", saveFailed:"Could not save to the cloud. Check your connection.", loading:"Loading…",
  users:"Users", usersDesc:"Manage accounts and what each user is allowed to do.",
  permissions:"User permissions", permissionsDesc:"What regular users (not admins) can do. Enforced by the database.",
  permAdd:"Can add transactions", permEditOwn:"Can edit and delete their own transactions", permViewAll:"Can see everyone's transactions",
  permViewDebts:"Can view the Debts page (read only)", permApproval:"New accounts must be approved by the admin first",
  permNote:"Admins can always do everything. Users can never open Settings, rename categories or manage other accounts.",
  accounts:"Accounts", accountsDesc:"Everyone who registered. Change roles or approve new accounts.", userName:"Name", userRole:"Role", userStatus:"Status",
  userEntries:"Entries", userJoined:"Joined", active:"Active", approve:"Activate", you:"You", clickToDisable:"Click to disable this account",
  lastAdmin:"There must be at least one active admin.",
  chooseEmoji:"Choose icon", resetIcon:"Reset", apply:"OK", iconUpdated:"Icon updated.", customEmoji:"Or type your own"
});
Object.assign(translations.ar, {
  authLogin:"تسجيل الدخول", authRegister:"إنشاء حساب", authWelcome:"أهلًا بعودتك", authWelcomeSub:"سجّل دخولك لتكمل إلى مساحة عملك.",
  registerSub:"أنشئ حسابًا لتبدأ في تسجيل المعاملات.", email:"البريد الإلكتروني", password:"كلمة المرور", confirmPassword:"تأكيد كلمة المرور", fullName:"الاسم بالكامل",
  forgotPassword:"نسيت كلمة المرور؟", forgotTitle:"استعادة كلمة المرور", forgotSub:"هنبعتلك رابط على الإيميل لاختيار كلمة مرور جديدة.", sendReset:"إرسال رابط الاستعادة",
  newPassword:"اختر كلمة مرور جديدة", resetSub:"اكتب كلمة المرور الجديدة لحسابك.", savePassword:"حفظ كلمة المرور", logout:"تسجيل الخروج",
  authFailed:"فشل تسجيل الدخول. راجع البريد وكلمة المرور.", emailTaken:"هذا البريد مسجّل بالفعل.", emailNotConfirmed:"أكّد بريدك الإلكتروني أولًا ثم سجّل الدخول.",
  tooMany:"محاولات كثيرة. استنى دقيقة وجرّب تاني.", fillAll:"من فضلك املأ كل الخانات.", passwordShort:"كلمة المرور لازم تكون 6 أحرف على الأقل.",
  passwordMismatch:"كلمتا المرور غير متطابقتين.", registeredConfirm:"تم إنشاء الحساب. افتح بريدك لتأكيده ثم سجّل الدخول.", resetSent:"تم إرسال رابط الاستعادة. افتح بريدك.",
  passwordUpdated:"تم تحديث كلمة المرور. تقدر تسجّل الدخول الآن.", pendingTitle:"في انتظار الموافقة", pendingSub:"تم إنشاء حسابك لكن المدير لم يفعّله بعد. ارجع بعد قليل.",
  checkAgain:"تحقق مرة أخرى", authError:"تعذّر التشغيل", configError:"تعذّر تحميل خدمة تسجيل الدخول. راجع الاتصال بالإنترنت والإعدادات في ملف config.js.",
  profileMissing:"حسابك لم يتم إعداده بعد. كلّم المدير.", roleAdmin:"مدير", roleUser:"مستخدم",
  noPermission:"ليس لديك صلاحية لتنفيذ هذا الإجراء.", saveFailed:"تعذّر الحفظ على السحابة. راجع اتصالك.", loading:"جارٍ التحميل…",
  users:"المستخدمون", usersDesc:"أدر الحسابات وما يُسمح لكل مستخدم بفعله.",
  permissions:"صلاحيات المستخدمين", permissionsDesc:"ما يستطيع المستخدمون العاديون (غير المديرين) فعله. قاعدة البيانات هي اللي بتطبّقها.",
  permAdd:"يمكنهم إضافة معاملات", permEditOwn:"يمكنهم تعديل وحذف معاملاتهم هم", permViewAll:"يمكنهم رؤية معاملات الجميع",
  permViewDebts:"يمكنهم رؤية صفحة الديون (للقراءة فقط)", permApproval:"الحسابات الجديدة تحتاج موافقة المدير أولًا",
  permNote:"المدير يستطيع فعل كل شيء دائمًا. المستخدم لا يستطيع فتح الإعدادات أو تغيير الفئات أو إدارة الحسابات الأخرى.",
  accounts:"الحسابات", accountsDesc:"كل من سجّل في التطبيق. غيّر الأدوار أو فعّل الحسابات الجديدة.", userName:"الاسم", userRole:"الدور", userStatus:"الحالة",
  userEntries:"المعاملات", userJoined:"تاريخ الانضمام", active:"نشط", approve:"تفعيل", you:"أنت", clickToDisable:"اضغط لتعطيل هذا الحساب",
  lastAdmin:"لازم يفضل مدير واحد نشط على الأقل.",
  chooseEmoji:"اختر أيقونة", resetIcon:"إعادة ضبط", apply:"تم", iconUpdated:"تم تحديث الأيقونة.", customEmoji:"أو اكتب أيقونتك"
});

const t = (key) => labelOverrides[lang]?.[key] ?? translations[lang][key] ?? translations.en[key] ?? key;
const fmt = (key, vars = {}) => t(key).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
const cur = () => settings.currency.trim() || t("currency");
const locale = () => (lang === "ar" ? "ar-EG-u-nu-latn" : "en-US");
const money = (n) => new Intl.NumberFormat(locale(), { minimumFractionDigits: 0, maximumFractionDigits: 2, useGrouping: !!settings.grouping }).format(n || 0);
const dateFormat = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "2-digit", month: "short", year: "numeric" });
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

/* ============ COUNT-UP ANIMATION ============ */
function animateNumber(el, endValue, render, duration = 900) {
  if (!el) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { el.textContent = render(endValue); return; }
  const start = performance.now();
  function frame(now) {
    const p = Math.min((now - start) / duration, 1);
    el.textContent = render(endValue * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(frame); else el.textContent = render(endValue);
  }
  requestAnimationFrame(frame);
}
const animateValue = (el, v) => { const end = Number(v) || 0; animateNumber(el, end, (n) => money(n === end ? end : Math.round(n))); };
const animateInt = (el, v) => animateNumber(el, Number(v) || 0, (n) => new Intl.NumberFormat(locale(), { useGrouping: !!settings.grouping }).format(Math.round(n)));

/* ============ APPLY SETTINGS ============ */
function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.style.setProperty("--blue", settings.accent);
  root.style.setProperty("--blue-2", shade(settings.accent, -0.18));
  root.style.setProperty("--orange", settings.expenseColor);
  $("brandName").textContent = settings.businessName;
  $("brandTag").textContent = settings.tagline;
  $("brandMark").textContent = settings.brandMark;
  document.title = settings.businessName || "Small Business Tracker";
  $("themeToggle").textContent = settings.theme === "dark" ? "☾" : "☀";
  $("currencySuffix").textContent = cur();
  $("cashType").value = settings.chartType.cash;
  $("reportType").value = settings.chartType.report;
  document.querySelectorAll("[data-widget]").forEach(el => el.classList.toggle("hidden", !settings.widgets[el.dataset.widget]));
  const c = settings.categories[lang];
  const opts = (list) => [...new Set(list)].map(x => `<option value="${escapeHtml(x)}">`).join("");
  $("allCategories").innerHTML = opts([...c.income, ...c.expense]);
  $("incomeCategories").innerHTML = opts(c.income);
  $("expenseCategories").innerHTML = opts(c.expense);
  fillMonthOptions();
  fillModalCategories();
  renderChips();
}
const pad2 = (n) => String(n).padStart(2, "0");
function fillMonthOptions() {
  const sel = $("dateMonth"), keep = sel.value;
  const names = new Intl.DateTimeFormat(locale(), { month: "long" });
  sel.innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${pad2(i + 1)} · ${names.format(new Date(2026, i, 1))}</option>`).join("");
  if (keep) sel.value = keep;
}
function readDateParts() {
  const y = Number($("dateYear").value), m = Number($("dateMonth").value), d = Number($("dateDay").value);
  if (!y || !m || !d || y < 1900 || y > 2200) return "";
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return "";
  return `${y}-${pad2(m)}-${pad2(d)}`;
}
const syncDateHidden = () => { $("dateInput").value = readDateParts(); };
function setDateParts(iso) {
  const [y, m, d] = (iso || today).split("-").map(Number);
  $("dateDay").value = d; $("dateMonth").value = m; $("dateYear").value = y;
  syncDateHidden();
}
function fillModalCategories() {
  const c = settings.categories[lang];
  $("categoryOptions").innerHTML = [...new Set(c[selectedType] || [])].map(x => `<option value="${escapeHtml(x)}">`).join("");
}
function setType(type) {
  selectedType = type;
  document.querySelectorAll(".type-option").forEach(x => x.classList.toggle("selected", x.dataset.type === type));
  fillModalCategories();
  renderChips();
}
// Most-used categories (of the selected type) as one-tap chips; defaults fill the gaps
function renderChips() {
  const box = $("categoryChips");
  if (!box) return;
  const usage = new Map();
  [...txCache.values()].filter(r => r.type === selectedType).forEach(r => {
    const k = catKey(r.category);
    const u = usage.get(k) || { name: r.category, count: 0 };
    u.count++; usage.set(k, u);
  });
  const list = [...usage.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  (settings.categories[lang][selectedType] || []).forEach(n => {
    if (list.length < 6 && !list.some(u => catKey(u.name) === catKey(n))) list.push({ name: n });
  });
  box.innerHTML = list.map(u => `<button type="button" class="chip ${selectedType}" data-chip="${escapeHtml(u.name)}" data-chip-type="${selectedType}">${catIcon(u.name)} ${escapeHtml(catLabel(u.name))}</button>`).join("");
}
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { if (lastData) { renderGoal(lastData); drawCharts(lastData); renderBudgets(lastRows); } renderDebts(); syncEditable(); renderAll(); }, 300);
}

function applyLanguage() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("[data-i18n]").forEach(el => el.textContent = t(el.dataset.i18n));
  document.querySelectorAll("[data-placeholder]").forEach(el => el.placeholder = t(el.dataset.placeholder));
  $("languageToggle").textContent = lang === "en" ? "عربي" : "English";
  $("editModeBtn").textContent = t("editTexts");
  $("editBanner").textContent = t("editModeHint");
  $("pageTitle").textContent = t(document.querySelector(".nav-item.active").dataset.view);
  $("descriptionInput").placeholder = t("optionalNote");
  applySettings();
  renderAccountBox();
  renderSettings();
  renderDebts();
  syncEditable();
  renderAll();
}

function toast(message, action) {
  if (permissionDenied && message === t("error")) { message = t("noPermission"); permissionDenied = false; }
  const el = $("toast");
  el.textContent = message;
  el.classList.remove("has-action");
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "toast-action"; b.textContent = action.label;
    b.onclick = () => { el.classList.remove("show"); action.fn(); };
    el.appendChild(b); el.classList.add("has-action");
  }
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), action ? 6000 : 2600);
}

/* ============ ROLES ============ */
const isAdmin = () => !cloud || profile?.role === "admin";
const can = (k) => isAdmin() || !!(settings.permissions || {})[k];
const canModifyRow = (r) => isAdmin() || (can("editOwn") && !!r.owner && r.owner === currentUser?.id);

/* ============ LOCAL MODE (no server: GitHub Pages, or opening the files directly) ============ */
let useLocal = false;
const LOCAL_TX_KEY = "biztrack-transactions";
const localLoad = () => readJSON(LOCAL_TX_KEY, []);
const localSave = (rows) => localStorage.setItem(LOCAL_TX_KEY, JSON.stringify(rows));
const round2 = (n) => Math.round(n * 100) / 100;
function validateTx(b) {
  const type = b.type, amount = Number(b.amount), category = String(b.category || "").trim();
  const date = String(b.transaction_date || "").slice(0, 10);
  if (!["income", "expense"].includes(type) || !(amount > 0) || !category || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid transaction");
  return { type, amount, category, description: String(b.description || "").trim(), transaction_date: date };
}
const rangeFilter = (q) => (r) => (!q.get("from") || r.transaction_date >= q.get("from")) && (!q.get("to") || r.transaction_date <= q.get("to"));
const matchesSearch = (r, search) => !search ||
  `${r.category} ${catInfo(r.category)?.en || ""} ${catInfo(r.category)?.ar || ""} ${r.description || ""}`.toLowerCase().includes(search);
function summarize(rows, q) {
  const f = rows.filter(rangeFilter(q));
  const sum = (type) => round2(f.filter(r => r.type === type).reduce((a, r) => a + Number(r.amount), 0));
  const income = sum("income"), expenses = sum("expense");
  const byMonth = {};
  rows.forEach(r => {
    const m = r.transaction_date.slice(0, 7);
    byMonth[m] ||= { month: m, income: 0, expenses: 0 };
    byMonth[m][r.type === "income" ? "income" : "expenses"] += Number(r.amount);
  });
  const monthly = Object.values(byMonth).sort((a, b) => a.month.localeCompare(b.month)).slice(-6)
    .map(m => ({ ...m, income: round2(m.income), expenses: round2(m.expenses) }));
  const cats = {};
  f.filter(r => r.type === "expense").forEach(r => {
    const k = catKey(r.category);
    cats[k] ||= { category: r.category, total: 0 };
    cats[k].total += Number(r.amount);
  });
  const categories = Object.values(cats).sort((a, b) => b.total - a.total).slice(0, 6).map(c => ({ ...c, total: round2(c.total) }));
  return { income, expenses, profit: round2(income - expenses), count: f.length, monthly, categories };
}
// Same endpoints and response shapes as the server, answered from this browser's storage
async function localApi(url, options = {}) {
  const u = new URL(url, location.href);
  const parts = u.pathname.slice(u.pathname.lastIndexOf("/api/") + 5).split("/").filter(Boolean);
  const method = (options.method || "GET").toUpperCase();
  const q = u.searchParams;
  const rows = localLoad();
  if (parts[0] === "summary") return summarize(rows, q);
  if (parts[0] === "transactions") {
    if (method === "GET") {
      const search = (q.get("search") || "").toLowerCase();
      return rows
        .filter(r => rangeFilter(q)(r) && (!q.get("type") || r.type === q.get("type")) && matchesSearch(r, search))
        .sort((a, b) => b.transaction_date.localeCompare(a.transaction_date) || b.id - a.id);
    }
    const body = options.body ? JSON.parse(options.body) : {};
    if (method === "POST") {
      const row = { id: rows.reduce((m, r) => Math.max(m, r.id), 0) + 1, ...validateTx(body) };
      rows.push(row); localSave(rows); return row;
    }
    const id = Number(parts[1]), i = rows.findIndex(r => r.id === id);
    if (i < 0) throw new Error("Not found");
    if (method === "PUT") { rows[i] = { id, ...validateTx(body) }; localSave(rows); return rows[i]; }
    if (method === "DELETE") { rows.splice(i, 1); localSave(rows); return null; }
  }
  throw new Error("Unknown endpoint");
}
async function detectBackend() {
  try {
    const r = await fetch("api/summary", { headers: { Accept: "application/json" } });
    useLocal = !(r.ok && (r.headers.get("content-type") || "").includes("json"));
  } catch { useLocal = true; }
}
function exportCsv(rows) {
  rows = [...rows].sort((a, b) => b.transaction_date.localeCompare(a.transaction_date) || b.id - a.id);
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = "\ufeff" + ["id,type,amount,category,description,transaction_date",
    ...rows.map(r => [r.id, r.type, r.amount, r.category, r.description, r.transaction_date].map(esc).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = "transactions.csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ============ CLOUD MODE (Supabase: real accounts, roles, shared data) ============ */
const CFG = window.BIZTRACK_CONFIG || {};
const cloudConfigured = !!(CFG.supabaseUrl && CFG.supabaseAnonKey);

function cloudFail(error) {
  permissionDenied = /row-level security|permission denied|violates|at least one/i.test(error?.message || "");
  throw new Error(error?.message || "Request failed");
}
// PostgREST returns at most 1000 rows per request, so read in pages
async function fetchAllTx(q) {
  const out = [], size = 1000;
  for (let from = 0; ; from += size) {
    let query = sb.from("transactions").select("*")
      .order("transaction_date", { ascending: false }).order("id", { ascending: false }).range(from, from + size - 1);
    if (q.get("type")) query = query.eq("type", q.get("type"));
    if (q.get("from")) query = query.gte("transaction_date", q.get("from"));
    if (q.get("to")) query = query.lte("transaction_date", q.get("to"));
    const { data, error } = await query;
    if (error) cloudFail(error);
    out.push(...data);
    if (data.length < size) break;
  }
  return out.map(r => ({ ...r, amount: Number(r.amount) }));
}
async function cloudApi(url, options = {}) {
  const u = new URL(url, location.href);
  const parts = u.pathname.slice(u.pathname.lastIndexOf("/api/") + 5).split("/").filter(Boolean);
  const method = (options.method || "GET").toUpperCase();
  const q = u.searchParams;
  permissionDenied = false;
  if (parts[0] === "summary") return summarize(await fetchAllTx(new URLSearchParams()), q);
  if (parts[0] === "transactions") {
    if (method === "GET") {
      const search = (q.get("search") || "").toLowerCase();
      return (await fetchAllTx(q)).filter(r => matchesSearch(r, search));
    }
    const body = options.body ? JSON.parse(options.body) : {};
    if (method === "POST") {
      const { data, error } = await sb.from("transactions").insert(validateTx(body)).select().single();
      if (error) cloudFail(error);
      return { ...data, amount: Number(data.amount) };
    }
    const id = Number(parts[1]);
    // an update/delete blocked by Row Level Security succeeds with 0 rows, so check for that
    if (method === "PUT") {
      const { data, error } = await sb.from("transactions").update(validateTx(body)).eq("id", id).select();
      if (error) cloudFail(error);
      if (!data?.length) { permissionDenied = true; throw new Error("No permission"); }
      return { ...data[0], amount: Number(data[0].amount) };
    }
    if (method === "DELETE") {
      const { data, error } = await sb.from("transactions").delete().eq("id", id).select();
      if (error) cloudFail(error);
      if (!data?.length) { permissionDenied = true; throw new Error("No permission"); }
      return null;
    }
  }
  throw new Error("Unknown endpoint");
}
async function cloudGetDoc(key) {
  const { data, error } = await sb.from("app_data").select("data").eq("key", key).maybeSingle();
  if (error) { console.error(error); return undefined; }   // undefined = could not read, null = no document yet
  return data ? data.data : null;
}
const docTimers = {};
function cloudSetDoc(key, payload, delay = 600) {
  if (!cloud || !isAdmin()) return;
  clearTimeout(docTimers[key]);
  docTimers[key] = setTimeout(async () => {
    const { error } = await sb.from("app_data").upsert({ key, data: payload, updated_at: new Date().toISOString() });
    if (error) { console.error(error); toast(t("saveFailed")); }
  }, delay);
}

/* ---- login / register screen ---- */
function setAuthMsg(text, kind = "err") {
  const el = $("authMsg");
  el.textContent = text || "";
  el.className = "auth-msg" + (text ? " " + kind : "");
}
function applyAuthText() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("#authScreen [data-i18n]").forEach(el => el.textContent = t(el.dataset.i18n));
  $("authLang").textContent = lang === "en" ? "عربي" : "English";
  $("authName").textContent = CFG.appName || settings.businessName;
  $("authMark").textContent = settings.brandMark;
  const titles = {
    login: ["authWelcome", "authWelcomeSub", "authLogin"], register: ["authRegister", "registerSub", "authRegister"],
    forgot: ["forgotTitle", "forgotSub", "sendReset"], reset: ["newPassword", "resetSub", "savePassword"],
    pending: ["pendingTitle", "pendingSub", ""], configError: ["authError", "configError", ""]
  }[authMode];
  $("authTitle").textContent = t(titles[0]);
  $("authSub").textContent = t(titles[1]);
  $("authSubmit").textContent = titles[2] ? t(titles[2]) : "";
}
function showAuth(mode, message) {
  authMode = mode;
  document.body.classList.add("auth-locked");
  $("authScreen").classList.remove("hidden");
  document.querySelectorAll("#authForm [data-for]").forEach(el => el.classList.toggle("hidden", !el.dataset.for.split(" ").includes(mode)));
  const formMode = ["login", "register", "forgot", "reset"].includes(mode);
  $("authForm").classList.toggle("hidden", !formMode);
  $("authTabs").classList.toggle("hidden", !["login", "register", "forgot"].includes(mode));
  $("authPending").classList.toggle("hidden", mode !== "pending");
  document.querySelectorAll(".auth-tab").forEach(b => b.classList.toggle("active", b.dataset.authTab === mode));
  $("authForgot").classList.toggle("hidden", mode !== "login");
  $("authPassword").autocomplete = mode === "login" ? "current-password" : "new-password";
  applyAuthText();
  setAuthMsg(message || "");
}
function hideAuth() {
  document.body.classList.remove("auth-locked");
  $("authScreen").classList.add("hidden");
}
function authError(err) {
  const m = String(err?.message || "");
  if (/invalid login/i.test(m)) return t("authFailed");
  if (/already registered|already been registered/i.test(m)) return t("emailTaken");
  if (/not confirmed/i.test(m)) return t("emailNotConfirmed");
  if (/rate limit|too many/i.test(m)) return t("tooMany");
  return m || t("error");
}
document.querySelectorAll(".auth-tab").forEach(b => b.addEventListener("click", () => showAuth(b.dataset.authTab)));
$("authForgot").addEventListener("click", () => showAuth("forgot"));
$("authLang").addEventListener("click", () => { lang = lang === "en" ? "ar" : "en"; localStorage.setItem("biztrack-language", lang); applyAuthText(); });
$("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("authEmail").value.trim(), pw = $("authPassword").value, pw2 = $("authPassword2").value, name = $("authFullName").value.trim();
  const btn = $("authSubmit");
  setAuthMsg("");
  try {
    if (authMode === "login") {
      if (!email || !pw) return setAuthMsg(t("authFailed"));
      btn.disabled = true;
      const { data, error } = await sb.auth.signInWithPassword({ email, password: pw });
      if (error) throw error;
      await enterApp(data.user);
    } else if (authMode === "register") {
      if (!name || !email) return setAuthMsg(t("fillAll"));
      if (pw.length < 6) return setAuthMsg(t("passwordShort"));
      if (pw !== pw2) return setAuthMsg(t("passwordMismatch"));
      btn.disabled = true;
      const { data, error } = await sb.auth.signUp({ email, password: pw, options: { data: { full_name: name }, emailRedirectTo: location.origin + location.pathname } });
      if (error) throw error;
      if (data.session) await enterApp(data.user); else setAuthMsg(t("registeredConfirm"), "ok");
    } else if (authMode === "forgot") {
      if (!email) return setAuthMsg(t("fillAll"));
      btn.disabled = true;
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      if (error) throw error;
      setAuthMsg(t("resetSent"), "ok");
    } else if (authMode === "reset") {
      if (pw.length < 6) return setAuthMsg(t("passwordShort"));
      if (pw !== pw2) return setAuthMsg(t("passwordMismatch"));
      btn.disabled = true;
      const { error } = await sb.auth.updateUser({ password: pw });
      if (error) throw error;
      recovering = false;
      const { data: { session } } = await sb.auth.getSession();
      if (session) await enterApp(session.user); else showAuth("login", t("passwordUpdated"));
    }
  } catch (err) { setAuthMsg(authError(err)); }
  finally { btn.disabled = false; }
});
async function signOutAndReload() {
  currentUser = null;
  try { await sb.auth.signOut(); } catch {}
  location.reload();
}
$("logoutBtn").addEventListener("click", signOutAndReload);
$("authLogout").addEventListener("click", signOutAndReload);
$("authRetry").addEventListener("click", async () => {
  const { data: { session } } = await sb.auth.getSession();
  if (session) await enterApp(session.user); else showAuth("login");
});

async function enterApp(user) {
  currentUser = user;
  const { data: prof, error } = await sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (error || !prof) {
    currentUser = null;
    try { await sb.auth.signOut(); } catch {}
    showAuth("login", t("profileMissing"));
    return;
  }
  profile = prof;
  if (!prof.active) { showAuth("pending"); return; }

  const doc = await cloudGetDoc("settings");
  if (doc?.settings) { settings = normalizeSettings(doc.settings); labelOverrides = doc.labels && typeof doc.labels === "object" ? doc.labels : {}; }
  else if (!isAdmin()) { settings = normalizeSettings({}); labelOverrides = {}; }
  else cloudSetDoc("settings", { settings, labels: labelOverrides }, 50);   // first run: move this browser's settings to the cloud
  const th = localStorage.getItem(THEME_KEY);
  if (th) settings.theme = th;

  if (isAdmin() || can("viewDebts")) {
    const d = await cloudGetDoc("debts");
    if (d === null && isAdmin()) cloudSetDoc("debts", { items: debts }, 50);
    else debts = Array.isArray(d?.items) ? d.items : [];
  } else debts = [];

  hideAuth();
  applyRoleUI();
  finishStart();
}
async function initCloud() {
  document.body.classList.add("auth-locked");
  if (!window.supabase) { showAuth("configError"); return; }
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
  cloud = true;
  sb.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") { recovering = true; showAuth("reset"); }
    else if (event === "SIGNED_OUT" && currentUser) location.reload();
  });
  const { data: { session } } = await sb.auth.getSession();
  if (recovering) return;
  if (session) await enterApp(session.user); else showAuth("login");
}

/* ---- role-based UI ---- */
function applyRoleUI() {
  const admin = isAdmin();
  document.body.classList.toggle("cloud-mode", cloud);
  document.body.classList.toggle("role-user", cloud && !admin);
  const show = (sel, on) => document.querySelectorAll(sel).forEach(el => el.classList.toggle("hidden", !on));
  show('.nav-item[data-view="settings"]', admin);
  show('.nav-item[data-view="users"]', cloud && admin);
  show('.nav-item[data-view="debts"]', admin || can("viewDebts"));
  show("#topAdd, #addFromTransactions", can("addTransactions"));
  $("editModeBtn").classList.toggle("hidden", !admin);
  $("goalInput").disabled = !admin;
  $("accountBox").classList.toggle("hidden", !cloud);
  renderAccountBox();
}
function renderAccountBox() {
  if (!cloud || !profile) return;
  const name = profile.full_name || profile.email || "";
  $("accountAvatar").textContent = (name.trim()[0] || "?").toUpperCase();
  $("accountName").textContent = name;
  $("accountRole").textContent = t(profile.role === "admin" ? "roleAdmin" : "roleUser");
  $("accountRole").className = "role-pill " + profile.role;
}

async function api(url, options = {}) {
  if (cloud) return cloudApi(url, options);
  if (useLocal) return localApi(url, options);
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  if (!response.ok) { let data = {}; try { data = await response.json(); } catch {} throw new Error(data.error || "Request failed"); }
  return response.status === 204 ? null : response.json();
}
function monthQuery(m) {
  if (!m) return "";
  const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  const last = String(new Date(y, mo, 0).getDate()).padStart(2, "0");
  return `?from=${m}-01&to=${m}-${last}`;
}
function prevMonth(m) {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
const loadSummary = (query = "") => api("api/summary" + query);
const loadTransactions = (query = "") => api("api/transactions" + query);
const txPayload = (r) => ({ type: r.type, amount: Number(r.amount), category: r.category, transaction_date: r.transaction_date, description: r.description || "" });
const updateTransaction = (r) => api(`api/transactions/${r.id}`, { method: "PUT", body: JSON.stringify(txPayload(r)) });
const createTransaction = (r) => api("api/transactions", { method: "POST", body: JSON.stringify(txPayload(r)) });

/* ============ DASHBOARD ============ */
const setText = (id, value) => { $(id).textContent = value; };
function setDelta(id, now, before, goodWhenUp) {
  const el = $(id);
  now = Number(now); before = Number(before);
  if (!before) { el.textContent = ""; el.className = "delta"; return; }
  const pct = (now - before) / Math.abs(before) * 100;
  if (Math.abs(pct) < 0.5) { el.textContent = `＝ ${t("vsLastMonth")}`; el.className = "delta"; return; }
  const up = pct > 0;
  const n = new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(Math.abs(pct));
  el.textContent = `${up ? "▲" : "▼"} ${n}% ${t("vsLastMonth")}`;
  el.className = "delta " + (up === goodWhenUp ? "good" : "bad");
}
function expenseByCategory(rows) {
  const out = {};
  rows.filter(r => r.type === "expense").forEach(r => {
    const k = catKey(r.category);
    out[k] ||= { name: r.category, total: 0 };
    out[k].total += Number(r.amount);
  });
  return out;
}
function budgetStatus(rows) {
  const spent = expenseByCategory(rows);
  return settings.budgets.filter(b => b.category && Number(b.amount) > 0).map(b => ({
    category: b.category, limit: Number(b.amount), spent: spent[catKey(b.category)]?.total || 0
  }));
}
function renderDashboard(data, rows, prev) {
  animateValue($("incomeTotal"), data.income);
  animateValue($("expenseTotal"), data.expenses);
  animateValue($("profitTotal"), data.profit);
  animateInt($("transactionCount"), data.count);
  setDelta("incomeDelta", data.income, prev?.income, true);
  setDelta("expenseDelta", data.expenses, prev?.expenses, false);
  setDelta("profitDelta", data.profit, prev?.profit, true);
  setText("reportIncome", money(data.income));
  setText("reportExpenses", money(data.expenses));
  setText("reportProfit", money(data.profit));
  const recent = rows.slice(0, 5);
  $("recentTable").innerHTML = recent.map(row => transactionRow(row, false)).join("");
  $("recentEmpty").style.display = recent.length ? "none" : "block";
  renderGoal(data);
  renderInsights(data, rows, prev);
  renderBudgets(rows);
  drawCharts(data);
}
function renderGoal(data) {
  const g = Number(settings.goal) || 0;
  const input = $("goalInput");
  if (document.activeElement !== input) input.value = g || "";
  const profit = Number(data.profit) || 0;
  const pct = g > 0 ? Math.max(0, Math.min(100, profit / g * 100)) : 0;
  const reached = g > 0 && profit >= g;
  $("goalFill").style.width = pct + "%";
  $("goalFill").classList.toggle("done", reached);
  $("goalFill").classList.toggle("empty", g > 0 && profit <= 0);
  const shownPct = Math.round(pct);   // always 0-100, based on the profit made from your transactions
  $("goalPct").textContent = g > 0 ? shownPct + "%" : "";
  $("goalPct").classList.toggle("outside", pct < 14);
  $("goalMax").textContent = g > 0 ? `${money(g)} ${cur()}` : "";
  $("goalText").textContent = g > 0
    ? fmt("goalProgress", { profit: money(profit), goal: money(g), cur: cur(), pct: shownPct })
    : t("goalNone");
}
function renderInsights(data, rows, prev) {
  const out = [];
  const add = (kind, icon, key, vars) => out.push({ kind, icon, text: fmt(key, vars) });
  const c = cur(), income = Number(data.income) || 0, expenses = Number(data.expenses) || 0, profit = Number(data.profit) || 0;
  const exp = Object.values(expenseByCategory(rows)).sort((a, b) => b.total - a.total);
  const month = $("dashboardMonth").value;

  if (profit < 0) add("warn", "⚠️", "insLoss", { amt: money(-profit), cur: c });
  else if (income > 0) add("good", "📈", "insMargin", { pct: Math.round(profit / income * 100) });
  if (income > 0 && expenses / income >= 0.8 && profit >= 0) add("warn", "💸", "insSpendRatio", { pct: Math.round(expenses / income * 100) });

  budgetStatus(rows).forEach(b => {
    const label = catLabel(b.category);
    if (b.spent > b.limit) add("warn", "🚨", "insBudgetOver", { cat: label, amt: money(b.spent - b.limit), cur: c });
    else if (b.spent >= b.limit * 0.8) add("warn", "⏳", "insBudgetNear", { cat: label, pct: Math.round(b.spent / b.limit * 100) });
  });

  const g = Number(settings.goal) || 0;
  if (g > 0) {
    if (profit >= g) add("good", "🎯", "insGoalDone", { amt: money(profit - g), cur: c });
    else add("info", "🎯", "insGoalLeft", { amt: money(g - Math.max(profit, 0)), cur: c });
  }
  if (exp[0] && expenses > 0) add(exp[0].total / expenses > 0.5 ? "warn" : "info", "🥧", "insTopCat", { cat: catLabel(exp[0].name), pct: Math.round(exp[0].total / expenses * 100) });

  const inc = {};
  rows.filter(r => r.type === "income").forEach(r => { const k = catKey(r.category); inc[k] ||= { name: r.category, total: 0 }; inc[k].total += Number(r.amount); });
  const topInc = Object.values(inc).sort((a, b) => b.total - a.total)[0];
  if (topInc && income > 0) add("good", "💰", "insTopIncome", { cat: catLabel(topInc.name), pct: Math.round(topInc.total / income * 100) });

  const biggest = rows.filter(r => r.type === "expense").sort((a, b) => Number(b.amount) - Number(a.amount))[0];
  if (biggest) add("info", "🔎", "insBigExpense", { amt: money(biggest.amount), cur: c, cat: catLabel(biggest.category) });

  if (month && month === today.slice(0, 7)) {
    const todayRows = rows.filter(r => String(r.transaction_date).slice(0, 10) === today);
    if (todayRows.length) {
      const sumT = (type) => todayRows.filter(r => r.type === type).reduce((a, r) => a + Number(r.amount), 0);
      add("info", "🗓️", "insToday", { inc: money(sumT("income")), exp: money(sumT("expense")), cur: c });
    }
  }
  if (month && expenses > 0) {
    const y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7));
    const daysInMonth = new Date(y, mo, 0).getDate();
    const now = new Date();
    const isCurrent = now.getFullYear() === y && now.getMonth() + 1 === mo;
    const elapsed = isCurrent ? now.getDate() : daysInMonth;
    add("info", "📅", "insDailySpend", { amt: money(expenses / elapsed), cur: c });
    if (isCurrent && elapsed < daysInMonth) add("info", "🔮", "insProjected", { amt: money(expenses / elapsed * daysInMonth), cur: c });
  }
  if (prev) {
    const change = (a, b, up, down, goodWhenUp) => {
      if (!(Number(b) > 0)) return;
      const pct = (a - b) / b * 100;
      if (Math.abs(pct) < 1) return;
      add((pct > 0) === goodWhenUp ? "good" : "warn", pct > 0 ? "⬆️" : "⬇️", pct > 0 ? up : down, { pct: Math.round(Math.abs(pct)) });
    };
    change(income, prev.income, "insIncomeUp", "insIncomeDown", true);
    change(expenses, prev.expenses, "insExpenseUp", "insExpenseDown", false);
  }
  if (!out.length) add("info", "💡", "noInsights", {});
  const rank = { warn: 0, good: 1, info: 2 };
  out.sort((a, b) => rank[a.kind] - rank[b.kind]);
  $("insightsList").innerHTML = out.slice(0, 6).map((x, i) => `<li class="${x.kind}" style="--i:${i}"><span class="ins-icon">${x.icon}</span><span>${escapeHtml(x.text)}</span></li>`).join("");
}
function renderBudgets(rows) {
  const list = budgetStatus(rows);
  $("budgetList").innerHTML = list.map(b => {
    const over = b.spent > b.limit;
    return `<div class="category-row budget-row"><span>${catIcon(b.category)} ${escapeHtml(catLabel(b.category))}</span><div class="category-track"><div class="category-fill ${over ? "over" : ""}" style="width:${Math.min(b.spent / b.limit * 100, 100)}%"></div></div><span class="category-value ${over ? "amount-expense" : ""}">${money(b.spent)} / ${money(b.limit)} ${escapeHtml(cur())}</span></div>`;
  }).join("");
  $("budgetEmpty").style.display = list.length ? "none" : "block";
}

/* ============ TRANSACTION ROWS ============ */
function transactionRow(row, actions = true) {
  const isIncome = row.type === "income";
  const typeLabel = isIncome ? t("incomeLabel") : t("expenseLabel");
  const mod = actions && canModifyRow(row);       // may this person edit/delete this row?
  const td = (field, extra = "") => {
    const cls = [extra, mod && field ? "editable" : ""].filter(Boolean).join(" ");
    return `<td${cls ? ` class="${cls}"` : ""}${mod && field ? ` data-field="${field}" title="${escapeHtml(t("clickToEdit"))}"` : ""}>`;
  };
  const amount = `${isIncome ? "+" : "−"} ${money(row.amount)} ${escapeHtml(cur())}`;
  const pill = mod
    ? `<button type="button" class="type-pill ${row.type}" data-toggle-type>${typeLabel}</button>`
    : `<span class="type-pill ${row.type}">${typeLabel}</span>`;
  const by = row.created_by_name ? `<small class="by">👤 ${escapeHtml(row.created_by_name)}</small>` : "";
  const btn = (attr, id, icon, title) => `<button class="action-btn" title="${escapeHtml(t(title))}" ${attr}="${id}">${icon}</button>`;
  const buttons = actions
    ? `<td class="align-end nowrap">${mod ? btn("data-edit", row.id, "✎", "edit") : ""}${can("addTransactions") ? btn("data-dup", row.id, "⧉", "duplicate") : ""}${mod ? btn("data-delete", row.id, "⌫", "remove") : ""}</td>`
    : "";
  return `<tr data-id="${row.id}">${td("transaction_date")}${dateFormat(row.transaction_date)}</td>${td("category")}<span class="cat-icon">${catIcon(row.category)}</span><strong>${escapeHtml(catLabel(row.category))}</strong></td>${td("description")}${escapeHtml(row.description || t("noDescription"))}${by}</td><td>${pill}</td>${td("amount", "align-end " + (isIncome ? "amount-income" : "amount-expense"))}${amount}</td>${buttons}</tr>`;
}
function startInlineEdit(td) {
  if (td.querySelector("input")) return;
  const row = txCache.get(Number(td.closest("tr").dataset.id));
  if (!row) return;
  const field = td.dataset.field;
  const original = td.innerHTML;
  const input = document.createElement("input");
  input.className = "inline-input";
  input.type = field === "transaction_date" ? "date" : field === "amount" ? "number" : "text";
  if (field === "amount") { input.step = "0.01"; input.min = "0.01"; }
  if (field === "category") input.setAttribute("list", row.type === "income" ? "incomeCategories" : "expenseCategories");
  const initial = field === "category" ? catLabel(row.category) : String(row[field] ?? "");
  input.value = initial;
  td.innerHTML = "";
  td.appendChild(input);
  input.focus();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    const raw = input.value.trim();
    if (!save || raw === initial) { td.innerHTML = original; return; }
    const value = field === "amount" ? Number(raw) : raw;
    const bad = (field === "amount" && !(value > 0)) || ((field === "category" || field === "transaction_date") && !value);
    if (bad) { toast(t("invalid")); td.innerHTML = original; return; }
    try { await updateTransaction({ ...row, [field]: value }); toast(t("updated")); await renderAll(); }
    catch (err) { toast(t("error")); td.innerHTML = original; console.error(err); }
  };
  input.addEventListener("keydown", e => { if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); });
  input.addEventListener("blur", () => finish(true));
}

/* ============ CHARTS ============ */
function chartOptions() {
  const c = chartTheme();
  return {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      tooltip: { backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, titleColor: c.title, bodyColor: c.body, padding: 10, cornerRadius: 8, displayColors: true }
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: c.tick, font: { size: 10 } } },
      y: { grid: { color: c.grid }, ticks: { color: c.tick, font: { size: 10 } }, border: { display: false } }
    }
  };
}
function monthlyConfig(data, type) {
  const p = palette();
  const ds = (label, values, color) => type === "line"
    ? { label, data: values, borderColor: color, backgroundColor: color + "33", tension: .35, fill: true, pointRadius: 3 }
    : { label, data: values, backgroundColor: color, borderRadius: 6 };
  return {
    type: type === "line" ? "line" : "bar",
    data: { labels: data.monthly.map(x => x.month), datasets: [ds(t("income"), data.monthly.map(x => x.income), p.blue), ds(t("expenses"), data.monthly.map(x => x.expenses), p.orange)] },
    options: chartOptions()
  };
}
function drawCharts(data) {
  const p = palette(), c = chartTheme();
  if (cashChart) cashChart.destroy();
  cashChart = new Chart($("cashFlowChart"), monthlyConfig(data, settings.chartType.cash));
  if (reportChart) reportChart.destroy();
  reportChart = new Chart($("reportChart"), monthlyConfig(data, settings.chartType.report));
  $("categoryEmpty").style.display = data.categories.length ? "none" : "block";
  if (categoryChart) categoryChart.destroy();
  categoryChart = new Chart($("categoryChart"), {
    type: "doughnut",
    data: { labels: data.categories.map(x => catLabel(x.category)), datasets: [{ data: data.categories.map(x => x.total), backgroundColor: [p.blue, p.green, p.orange, p.purple, p.pink, p.cyan], borderWidth: 0 }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: "70%",
      plugins: {
        legend: { position: "bottom", labels: { usePointStyle: true, boxWidth: 7, padding: 14, font: { size: 10 }, color: c.tick } },
        tooltip: { backgroundColor: c.tooltipBg, borderColor: c.tooltipBorder, borderWidth: 1, titleColor: c.title, bodyColor: c.body, padding: 10, cornerRadius: 8 }
      }
    }
  });
  const total = data.categories.reduce((s, x) => s + Number(x.total), 0);
  $("topCategories").innerHTML = data.categories.map(x => `<div class="category-row"><span>${catIcon(x.category)} ${escapeHtml(catLabel(x.category))}</span><div class="category-track"><div class="category-fill" style="width:${total ? x.total / total * 100 : 0}%"></div></div><span class="category-value">${money(x.total)} ${escapeHtml(cur())}</span></div>`).join("");
  $("topCategoriesEmpty").style.display = data.categories.length ? "none" : "block";
}

/* ============ DATA LOADING ============ */
async function renderAll() {
  try {
    const month = $("dashboardMonth").value;
    const query = monthQuery(month);
    const [summary, rows, prev] = await Promise.all([
      loadSummary(query), loadTransactions(query),
      month ? loadSummary(monthQuery(prevMonth(month))).catch(() => null) : null
    ]);
    lastData = summary; lastRows = rows; lastPrev = prev;
    rows.forEach(r => txCache.set(r.id, r));
    renderDashboard(summary, rows, prev);
    await renderTransactionList();
  } catch (e) { toast(t("error")); console.error(e); }
}
function sortRows(rows) {
  const { key, dir } = sortState, m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let x = a[key], y = b[key];
    if (key === "amount") { x = Number(x); y = Number(y); } else { x = String(x || "").toLowerCase(); y = String(y || "").toLowerCase(); }
    return x < y ? -m : x > y ? m : 0;
  });
}
function updateSortIndicators() {
  document.querySelectorAll("th[data-sort]").forEach(th => {
    const active = th.dataset.sort === sortState.key;
    th.dataset.dir = active ? sortState.dir : "";
    th.setAttribute("aria-sort", active ? (sortState.dir === "asc" ? "ascending" : "descending") : "none");
  });
}
async function renderTransactionList() {
  const params = new URLSearchParams();
  if ($("typeFilter").value) params.set("type", $("typeFilter").value);
  if ($("searchInput").value.trim()) params.set("search", $("searchInput").value.trim());
  if ($("fromFilter").value) params.set("from", $("fromFilter").value);
  if ($("toFilter").value) params.set("to", $("toFilter").value);
  const rows = sortRows(await loadTransactions(params.toString() ? "?" + params.toString() : ""));
  rows.forEach(r => txCache.set(r.id, r));
  $("transactionsTable").innerHTML = rows.map(row => transactionRow(row, true)).join("");
  $("transactionsEmpty").style.display = rows.length ? "none" : "block";
  const sum = (type) => rows.filter(r => r.type === type).reduce((a, r) => a + Number(r.amount), 0);
  $("listSummary").textContent = rows.length
    ? fmt("listSummary", { n: rows.length, inc: money(sum("income")), exp: money(sum("expense")), net: money(sum("income") - sum("expense")), cur: cur() })
    : "";
  updateSortIndicators();
}
function showView(view) {
  if ((view === "settings" && !isAdmin()) || (view === "users" && !(cloud && isAdmin())) || (view === "debts" && !(isAdmin() || can("viewDebts")))) view = "dashboard";
  document.querySelectorAll(".view").forEach(el => el.classList.add("hidden"));
  $(`${view}View`).classList.remove("hidden");
  document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.view === view));
  $("pageTitle").textContent = t(view);
  $("sidebar").classList.remove("open");
  if (view === "transactions") renderTransactionList();
  if (view === "settings") { renderSettings(); syncEditable(); }
  if (view === "debts") { renderDebts(); syncEditable(); }
  if (view === "users") renderUsers().then(syncEditable);
}

/* ============ MODAL ============ */
function openModal(row = null) {
  $("transactionModal").classList.remove("hidden");
  $("transactionForm").reset();
  $("transactionId").value = row?.id || "";
  setType(row?.type || "income");
  $("amountInput").value = row?.amount || "";
  $("categoryInput").value = row ? catLabel(row.category) : "";
  setDateParts(row?.transaction_date || today);
  $("descriptionInput").value = row?.description || "";
  $("modalTitle").textContent = row ? t("editTransaction") : t("addTransaction");
  $("saveTransaction").textContent = t("saveTransaction");
  setTimeout(() => $("amountInput").focus(), 30);
}
const closeModal = () => $("transactionModal").classList.add("hidden");

/* ============ SETTINGS VIEW ============ */
const L = (k, tag = "span", cls = "") => `<${tag} class="${cls}" data-i18n="${k}">${escapeHtml(t(k))}</${tag}>`;
const head = (title, desc) => `<div class="panel-heading"><div>${L(title, "h3")}${L(desc, "p")}</div></div>`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

function renderSettings() {
  const root = $("settingsRoot");
  if (!root) return;
  const s = settings;
  const catRows = (type) => s.categories[lang][type].map((name, i) =>
    `<div class="cat-row"><button type="button" class="emoji-btn" data-action="pick-emoji" data-type="${type}" data-i="${i}" title="${escapeHtml(t("chooseEmoji"))}">${catIcon(name)}</button><input data-cat-type="${type}" data-cat-i="${i}" value="${escapeHtml(name)}" aria-label="${escapeHtml(name)}"><button type="button" class="action-btn" data-action="remove-cat" data-type="${type}" data-i="${i}" title="${escapeHtml(t("remove"))}">×</button></div>`).join("");
  const catAdd = (type) =>
    `<div class="cat-row cat-add"><span class="cat-icon">＋</span><input data-cat-new="${type}" placeholder="${escapeHtml(t("newCategory"))}"><button type="button" class="secondary-btn" data-action="add-cat" data-type="${type}">${escapeHtml(t("addCategory"))}</button></div>`;
  const widgetKeys = { stats: "widgetStats", goal: "widgetGoal", charts: "widgetCharts", insights: "widgetInsights", recent: "widgetRecent" };
  root.innerHTML = `<div class="settings-grid">
    <article class="panel">${head("identity", "identityDesc")}
      <div class="field">${L("businessName")}<input data-s="businessName" value="${escapeHtml(s.businessName)}"></div>
      <div class="field">${L("tagline")}<input data-s="tagline" value="${escapeHtml(s.tagline)}"></div>
      <div class="field">${L("logoMark")}<input data-s="brandMark" maxlength="2" value="${escapeHtml(s.brandMark)}"></div>
      <div class="field">${L("currencyLabel")}<input data-s="currency" placeholder="${escapeHtml(translations[lang].currency)}" value="${escapeHtml(s.currency)}">${L("currencyHint", "small")}</div>
    </article>
    <article class="panel">${head("appearance", "appearanceDesc")}
      <div class="field">${L("theme")}<select data-s="theme"><option value="dark" ${s.theme === "dark" ? "selected" : ""}>${escapeHtml(t("dark"))}</option><option value="light" ${s.theme === "light" ? "selected" : ""}>${escapeHtml(t("light"))}</option></select></div>
      <div class="field">${L("accentColor")}<input type="color" data-s="accent" value="${escapeHtml(s.accent)}"></div>
      <div class="field">${L("expenseColor")}<input type="color" data-s="expenseColor" value="${escapeHtml(s.expenseColor)}"></div>
      <label class="check-row"><input type="checkbox" data-s-check="grouping" ${s.grouping ? "checked" : ""}>${L("thousandsSep")}</label>
    </article>
    <article class="panel">${head("widgets", "widgetsDesc")}
      ${Object.entries(widgetKeys).map(([k, label]) => `<label class="check-row"><input type="checkbox" data-widget-toggle="${k}" ${s.widgets[k] ? "checked" : ""}>${L(label)}</label>`).join("")}
    </article>
    <article class="panel span-2">${head("categoriesTitle", "categoriesDesc")}
      <div class="cat-columns">
        <div><div class="cat-col-title income">${L("incomeCategories")}</div>${catRows("income")}${catAdd("income")}</div>
        <div><div class="cat-col-title expense">${L("expenseCategories")}</div>${catRows("expense")}${catAdd("expense")}</div>
      </div>
      ${L("categoriesHint", "small", "cat-hint")}
    </article>
    <article class="panel">${head("budgetsTitle", "budgetsSettingsDesc")}
      ${s.budgets.map((b, i) => `<div class="row-edit"><input data-b="category" data-i="${i}" list="expenseCategories" placeholder="${escapeHtml(t("budgetCategory"))}" value="${escapeHtml(b.category)}"><input type="number" data-b="amount" data-i="${i}" min="0" step="50" placeholder="${escapeHtml(t("budgetAmount"))}" value="${escapeHtml(b.amount)}"><button type="button" class="action-btn" data-action="remove-budget" data-i="${i}" title="${escapeHtml(t("remove"))}">×</button></div>`).join("")}
      <button type="button" class="secondary-btn" data-action="add-budget">${escapeHtml(t("addBudget"))}</button>
    </article>
    <article class="panel">${head("backup", "backupDesc")}
      <div class="btn-stack">
        <button type="button" class="secondary-btn" data-action="export-settings">${escapeHtml(t("exportSettings"))}</button>
        <button type="button" class="secondary-btn" data-action="import-settings">${escapeHtml(t("importSettings"))}</button>
        <button type="button" class="secondary-btn" data-action="reset-labels">${escapeHtml(t("resetLabels"))}</button>
        <button type="button" class="secondary-btn danger" data-action="reset-all">${escapeHtml(t("resetAll"))}</button>
      </div>
    </article>
    <article class="panel span-2">${head("recurringTitle", "recurringDesc")}
      ${s.recurring.map((r, i) => `<div class="row-edit recurring-row"><select data-r="type" data-i="${i}"><option value="income" ${r.type === "income" ? "selected" : ""}>${escapeHtml(t("recurringIncome"))}</option><option value="expense" ${r.type === "expense" ? "selected" : ""}>${escapeHtml(t("recurringExpense"))}</option></select><input data-r="category" data-i="${i}" list="allCategories" placeholder="${escapeHtml(t("category"))}" value="${escapeHtml(r.category)}"><input type="number" data-r="amount" data-i="${i}" min="0" step="0.01" placeholder="${escapeHtml(t("amount"))}" value="${escapeHtml(r.amount)}"><input type="number" data-r="day" data-i="${i}" min="1" max="31" placeholder="${escapeHtml(t("dayOfMonth"))}" value="${escapeHtml(r.day)}"><input data-r="description" data-i="${i}" placeholder="${escapeHtml(t("description"))}" value="${escapeHtml(r.description)}"><button type="button" class="action-btn" data-action="remove-recurring" data-i="${i}" title="${escapeHtml(t("remove"))}">×</button></div>`).join("")}
      <div class="btn-row"><button type="button" class="secondary-btn" data-action="add-recurring">${escapeHtml(t("addRecurring"))}</button>${s.recurring.length ? `<button type="button" class="primary-btn" data-action="apply-recurring">${escapeHtml(t("applyRecurring"))}</button>` : ""}</div>
    </article>
  </div>`;
}
/* ---- categories: add / rename (updates every transaction using it) / remove ---- */
function categoryConflict(name, type, ignoreIndex = null) {
  const n = name.trim().toLowerCase(), c = settings.categories[lang];
  const duplicate = ["income", "expense"].some(tp => c[tp].some((x, j) => x.trim().toLowerCase() === n && !(tp === type && j === ignoreIndex)));
  const info = catInfo(name);
  return duplicate || (info && info.type !== type);
}
async function renameCategory(type, i, newName) {
  const list = settings.categories[lang][type];
  const oldName = list[i];
  newName = newName.trim();
  const reset = () => { renderSettings(); syncEditable(); };
  if (!newName || newName === oldName) return reset();
  if (categoryConflict(newName, type, i)) { toast(t("categoryExists")); return reset(); }
  const oldKey = catKey(oldName), oldIcon = catIcon(oldName);
  let n = 0;
  try {
    const all = await loadTransactions("");
    const affected = all.filter(r => r.type === type && catKey(r.category) === oldKey && r.category !== newName);
    for (let k = 0; k < affected.length; k += 10)
      await Promise.all(affected.slice(k, k + 10).map(r => updateTransaction({ ...r, category: newName })));
    n = affected.length;
  } catch (err) { toast(t("error")); console.error(err); return reset(); }
  list[i] = newName;
  if (oldIcon !== "🏷️") settings.categoryIcons[catKey(newName)] = oldIcon;   // keep the emoji after a rename
  if (catKey(newName) !== oldKey) delete settings.categoryIcons[oldKey];
  if (type === "expense") settings.budgets.forEach(b => { if (b.category && catKey(b.category) === oldKey) b.category = newName; });
  settings.recurring.forEach(r => { if (r.type === type && r.category && catKey(r.category) === oldKey) r.category = newName; });
  saveSettings(); applySettings(); reset();
  toast(fmt("categoryRenamed", { n }));
  await renderAll();
}
function addCategory(type) {
  const input = document.querySelector(`[data-cat-new="${type}"]`);
  const name = input?.value.trim();
  if (!name) return;
  if (categoryConflict(name, type)) { toast(t("categoryExists")); return; }
  settings.categories[lang][type].push(name);
  saveSettings(); applySettings(); renderSettings(); syncEditable();
  toast(t("categoryAdded"));
  document.querySelector(`[data-cat-new="${type}"]`)?.focus();
}

$("settingsRoot").addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.s) {
    const k = el.dataset.s;
    settings[k] = el.value;
    if (k === "businessName" && !el.value.trim()) settings[k] = DEFAULTS[k];
    saveSettings(); applySettings();
    if (["currency", "accent", "expenseColor", "theme"].includes(k)) scheduleRefresh();
  } else if (el.dataset.sCheck) {
    settings[el.dataset.sCheck] = el.checked; saveSettings(); scheduleRefresh();
  } else if (el.dataset.widgetToggle) {
    settings.widgets[el.dataset.widgetToggle] = el.checked; saveSettings(); applySettings();
  } else if (el.dataset.b) {
    settings.budgets[el.dataset.i][el.dataset.b] = el.dataset.b === "amount" ? Number(el.value) : el.value;
    saveSettings(); scheduleRefresh();
  } else if (el.dataset.r) {
    settings.recurring[el.dataset.i][el.dataset.r] = ["amount", "day"].includes(el.dataset.r) ? Number(el.value) : el.value;
    saveSettings();
  }
});
$("settingsRoot").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn || editMode) return;
  const i = Number(btn.dataset.i);
  switch (btn.dataset.action) {
    case "add-budget": settings.budgets.push({ category: "", amount: 0 }); saveSettings(); renderSettings(); break;
    case "remove-budget": settings.budgets.splice(i, 1); saveSettings(); renderSettings(); scheduleRefresh(); break;
    case "add-recurring": settings.recurring.push({ id: uid(), type: "expense", category: "", amount: 0, day: 1, description: "" }); saveSettings(); renderSettings(); break;
    case "pick-emoji": openEmojiPicker(btn); break;
    case "add-cat": addCategory(btn.dataset.type); break;
    case "remove-cat":
      settings.categories[lang][btn.dataset.type].splice(i, 1);
      saveSettings(); applySettings(); renderSettings(); syncEditable(); toast(t("categoryRemoved")); break;
    case "remove-recurring": settings.recurring.splice(i, 1); saveSettings(); renderSettings(); break;
    case "apply-recurring": await applyRecurring(); break;
    case "export-settings": exportSettings(); break;
    case "import-settings": $("importFile").click(); break;
    case "reset-labels": labelOverrides = {}; saveLabels(); applyLanguage(); toast(t("labelsReset")); break;
    case "reset-all":
      if (confirm(t("resetConfirm"))) {
        if (cloud) {
          const fresh = normalizeSettings({});
          fresh.permissions = settings.permissions;          // keep who-can-do-what
          const { error } = await sb.from("app_data").upsert({ key: "settings", data: { settings: fresh, labels: {} }, updated_at: new Date().toISOString() });
          if (error) { toast(t("error")); break; }
        }
        localStorage.removeItem(SETTINGS_KEY); localStorage.removeItem(LABELS_KEY); localStorage.removeItem(THEME_KEY); location.reload();
      }
      break;
  }
});
$("settingsRoot").addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.s === "theme") { settings.theme = el.value; saveSettings(); applySettings(); scheduleRefresh(); }
  else if (el.dataset.catI !== undefined) renameCategory(el.dataset.catType, Number(el.dataset.catI), el.value);
});
$("settingsRoot").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target.dataset.catNew) { e.preventDefault(); addCategory(e.target.dataset.catNew); }
  else if (e.target.dataset.catI !== undefined) { e.preventDefault(); e.target.blur(); }
});

async function applyRecurring() {
  const month = $("dashboardMonth").value || today.slice(0, 7);
  const done = (settings.recurringApplied[month] ||= []);
  const last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  let n = 0;
  try {
    for (const r of settings.recurring) {
      if (done.includes(r.id) || !(Number(r.amount) > 0) || !r.category.trim()) continue;
      const day = String(Math.min(Math.max(Number(r.day) || 1, 1), last)).padStart(2, "0");
      await createTransaction({ type: r.type, amount: r.amount, category: r.category.trim(), description: r.description, transaction_date: `${month}-${day}` });
      done.push(r.id); n++;
    }
  } catch (err) { toast(t("error")); console.error(err); }
  saveSettings();
  toast(n ? fmt("recurringApplied", { n, month }) : t("recurringNone"));
  if (n) await renderAll();
}
function exportSettings() {
  const payload = { settings, labels: labelOverrides, debts };
  if (useLocal) payload.transactions = localLoad();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = "biztrack-backup.json"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0]; e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.settings !== "object") throw new Error("bad");
    settings = normalizeSettings(data.settings);
    labelOverrides = data.labels && typeof data.labels === "object" ? data.labels : {};
    if (Array.isArray(data.debts)) { debts = data.debts; saveDebts(); }
    if (useLocal && Array.isArray(data.transactions)) { localSave(data.transactions.map((r, i) => ({ id: i + 1, ...validateTx(r) }))); txCache.clear(); }
    saveSettings(); saveLabels(); applyLanguage(); toast(t("importDone"));
  } catch { toast(t("importFail")); }
});

/* ============ EDIT-TEXTS MODE ============ */
function syncEditable() {
  document.querySelectorAll("[data-i18n]:not(option), [data-setting]").forEach(el => {
    if (editMode) { el.contentEditable = "true"; el.spellcheck = false; } else el.removeAttribute("contenteditable");
  });
}
function setEditMode(on) {
  editMode = on;
  document.body.classList.toggle("edit-mode", on);
  $("editModeBtn").classList.toggle("active", on);
  $("editBanner").classList.toggle("hidden", !on);
  syncEditable();
  if (!on && document.activeElement?.isContentEditable) document.activeElement.blur();
}
$("editModeBtn").addEventListener("click", () => setEditMode(!editMode));
document.addEventListener("focusout", (e) => {
  if (!editMode) return;
  const el = e.target;
  if (el.dataset?.i18n) {
    const key = el.dataset.i18n, val = el.textContent.trim();
    labelOverrides[lang] ||= {};
    if (val) labelOverrides[lang][key] = val; else delete labelOverrides[lang][key];
    saveLabels();
    const finalText = t(key);
    document.querySelectorAll(`[data-i18n="${CSS.escape(key)}"]`).forEach(o => { o.textContent = finalText; });
    const active = document.querySelector(".nav-item.active")?.dataset.view;
    if (active) $("pageTitle").textContent = t(active);
  } else if (el.dataset?.setting) {
    const k = el.dataset.setting;
    settings[k] = el.textContent.trim() || DEFAULTS[k];
    saveSettings(); applySettings();
  }
});
document.addEventListener("keydown", (e) => {
  if (editMode && e.target.isContentEditable && e.key === "Enter") { e.preventDefault(); e.target.blur(); }
}, true);
// In edit mode, clicking a label must edit it instead of triggering its button/link.
document.addEventListener("click", (e) => {
  if (!editMode) return;
  const target = e.target.closest("[data-i18n],[data-setting]");
  if (target && target.closest("button:not(.nav-item), a, th")) { e.preventDefault(); e.stopPropagation(); }
}, true);

/* ============ EVENTS ============ */
document.querySelectorAll(".nav-item").forEach(el => el.addEventListener("click", () => showView(el.dataset.view)));
document.querySelectorAll("[data-go]").forEach(el => el.addEventListener("click", () => showView(el.dataset.go)));
$("languageToggle").addEventListener("click", () => { lang = lang === "en" ? "ar" : "en"; localStorage.setItem("biztrack-language", lang); applyLanguage(); });
$("themeToggle").addEventListener("click", () => { settings.theme = settings.theme === "dark" ? "light" : "dark"; saveSettings(); applySettings(); renderSettings(); syncEditable(); scheduleRefresh(); });
$("topAdd").addEventListener("click", () => openModal());
$("addFromTransactions").addEventListener("click", () => openModal());
$("closeModal").addEventListener("click", closeModal);
$("cancelModal").addEventListener("click", closeModal);
$("transactionModal").addEventListener("mousedown", (e) => { if (e.target === $("transactionModal")) closeModal(); });
$("mobileMenu").addEventListener("click", () => $("sidebar").classList.toggle("open"));
$("dashboardMonth").addEventListener("change", renderAll);
$("printReport").addEventListener("click", () => window.print());
$("goalInput").addEventListener("input", () => { settings.goal = Number($("goalInput").value) || 0; saveSettings(); if (lastData) renderGoal(lastData); });
$("cashType").addEventListener("change", (e) => { settings.chartType.cash = e.target.value; saveSettings(); if (lastData) drawCharts(lastData); });
$("reportType").addEventListener("change", (e) => { settings.chartType.report = e.target.value; saveSettings(); if (lastData) drawCharts(lastData); });
document.querySelectorAll(".type-option").forEach(el => el.addEventListener("click", () => setType(el.dataset.type)));
// Picking/typing a known category switches the type automatically (Rent -> expense, Sales -> income)
$("categoryInput").addEventListener("input", () => {
  const type = categoryType($("categoryInput").value);
  if (type && type !== selectedType) setType(type);
});
["dateDay", "dateMonth", "dateYear"].forEach(id => $(id).addEventListener("input", syncDateHidden));
document.querySelectorAll("[data-date-shift]").forEach(b => b.addEventListener("click", () => {
  const d = new Date(); d.setDate(d.getDate() + Number(b.dataset.dateShift));
  setDateParts(localISO(d));
}));
$("categoryChips").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-chip]");
  if (!chip) return;
  setType(chip.dataset.chipType);
  $("categoryInput").value = catLabel(chip.dataset.chip);
  $("amountInput").focus();
});
["searchInput", "typeFilter", "fromFilter", "toFilter"].forEach(id => $(id).addEventListener(id === "searchInput" ? "input" : "change", () => renderTransactionList()));
// Quick date ranges for the transactions list (week starts on Saturday)
document.querySelectorAll("[data-range]").forEach(btn => btn.addEventListener("click", () => {
  const now = new Date(), r = btn.dataset.range;
  let from = "", to = "";
  if (r === "today") from = to = localISO(now);
  else if (r === "week") { const d = new Date(now); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); from = localISO(d); to = localISO(now); }
  else if (r === "month") { from = localISO(new Date(now.getFullYear(), now.getMonth(), 1)); to = localISO(new Date(now.getFullYear(), now.getMonth() + 1, 0)); }
  else if (r === "last30") { const d = new Date(now); d.setDate(d.getDate() - 29); from = localISO(d); to = localISO(now); }
  $("fromFilter").value = from; $("toFilter").value = to;
  document.querySelectorAll("[data-range]").forEach(b => b.classList.toggle("active", b === btn));
  renderTransactionList();
}));
["fromFilter", "toFilter"].forEach(id => $(id).addEventListener("input", () => document.querySelectorAll("[data-range]").forEach(b => b.classList.remove("active"))));
document.querySelectorAll("th[data-sort]").forEach(th => th.addEventListener("click", () => {
  const key = th.dataset.sort;
  sortState = { key, dir: sortState.key === key && sortState.dir === "desc" ? "asc" : "desc" };
  renderTransactionList();
}));

$("transactionForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  syncDateHidden();
  const data = { type: selectedType, amount: Number($("amountInput").value), category: $("categoryInput").value.trim(), transaction_date: $("dateInput").value, description: $("descriptionInput").value.trim() };
  if (!(data.amount > 0) || !data.category || !data.transaction_date) { toast(t("invalid")); return; }
  try {
    const id = $("transactionId").value;
    const res = await api(id ? `api/transactions/${id}` : "api/transactions", { method: id ? "PUT" : "POST", body: JSON.stringify(data) });
    closeModal();
    const typeName = t(data.type === "income" ? "incomeLabel" : "expenseLabel");
    await renderAll();
    const over = data.type === "expense" && budgetStatus(lastRows).find(b => catKey(b.category) === catKey(data.category) && b.spent > b.limit);
    if (res && res.type && res.type !== data.type) toast(fmt("typeMismatch", { type: t(res.type === "income" ? "incomeLabel" : "expenseLabel") }));
    else if (over) toast(`${id ? t("updated") : t("saved")} · ` + fmt("budgetAlert", { cat: catLabel(over.category), amt: money(over.spent - over.limit), cur: cur() }));
    else toast(`${id ? t("updated") : t("saved")} (${typeName})`);
  } catch (err) { toast(t("error")); console.error(err); }
});

$("transactionsTable").addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-edit]"), del = e.target.closest("[data-delete]"), dup = e.target.closest("[data-dup]");
  const pill = e.target.closest("[data-toggle-type]"), cell = e.target.closest("td.editable");
  try {
    if (edit) { const row = txCache.get(Number(edit.dataset.edit)); if (row) openModal(row); return; }
    if (dup) {
      const row = txCache.get(Number(dup.dataset.dup));
      if (row) { await createTransaction({ ...row, transaction_date: today }); toast(t("duplicated")); await renderAll(); }
      return;
    }
    if (del) {
      const row = txCache.get(Number(del.dataset.delete));
      await api(`api/transactions/${del.dataset.delete}`, { method: "DELETE" });
      await renderAll();
      toast(t("deleted"), row && { label: t("undo"), fn: async () => { try { await createTransaction(row); toast(t("restored")); await renderAll(); } catch { toast(t("error")); } } });
      return;
    }
    if (pill) {
      const row = txCache.get(Number(pill.closest("tr").dataset.id));
      if (row) { await updateTransaction({ ...row, type: row.type === "income" ? "expense" : "income" }); toast(t("updated")); await renderAll(); }
      return;
    }
    if (cell && !editMode) startInlineEdit(cell);
  } catch (err) { toast(t("error")); console.error(err); }
});

// Keyboard shortcuts: N = new transaction, / = search, Esc = close
document.addEventListener("keydown", (e) => {
  const typing = e.target.closest?.("input, textarea, select, [contenteditable=true]");
  if (e.key === "Escape" && !$("emojiPop").classList.contains("hidden")) { closeEmojiPicker(); return; }
  if (e.key === "Escape") { if (!$("transactionModal").classList.contains("hidden")) closeModal(); else if (editMode) setEditMode(false); return; }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.toLowerCase() === "n") { e.preventDefault(); openModal(); }
  if (e.key === "/") { e.preventDefault(); showView("transactions"); $("searchInput").focus(); }
});

/* ============ DEBTS (money owed to you / by you) ============ */
const DEBTS_KEY = "biztrack-debts";
let debts = readJSON(DEBTS_KEY, []);
let debtFilter = "all";
const saveDebts = () => {
  if (cloud) cloudSetDoc("debts", { items: debts });
  else localStorage.setItem(DEBTS_KEY, JSON.stringify(debts));
};

function renderDebts() {
  const root = $("debtsRoot");
  if (!root) return;
  const open = debts.filter(d => !d.paid);
  const total = (kind) => open.filter(d => d.kind === kind).reduce((a, d) => a + (Number(d.amount) || 0), 0);
  const isLate = (d) => !d.paid && d.due && d.due < today;
  const lateCount = open.filter(isLate).length;
  const filters = [["all", "allDebts"], ["owed_to_me", "owedToMe"], ["i_owe", "iOwe"], ["paid", "paid"]];
  const list = debts
    .filter(d => debtFilter === "all" || (debtFilter === "paid" ? d.paid : (!d.paid && d.kind === debtFilter)))
    .sort((a, b) => (a.paid - b.paid) || String(a.due || "9999").localeCompare(String(b.due || "9999")));
  const ro = !isAdmin();
  const dis = ro ? " disabled" : "";
  const row = (d) => {
    const late = isLate(d);
    const status = d.paid ? ["income", t("paid")] : late ? ["expense", t("overdue")] : ["pending", t("pending")];
    return `<tr class="${d.paid ? "paid-row" : ""}" data-id="${d.id}">
      <td><input class="cell-input" data-df="person"${dis} value="${escapeHtml(d.person)}"></td>
      <td><span class="type-pill ${d.kind === "owed_to_me" ? "income" : "expense"}">${escapeHtml(t(d.kind === "owed_to_me" ? "owedToMe" : "iOwe"))}</span></td>
      <td><input class="cell-input num" type="number" min="0" step="0.01" data-df="amount"${dis} value="${escapeHtml(d.amount)}"></td>
      <td><input class="cell-input ${late ? "late" : ""}" type="date" data-df="due"${dis} value="${escapeHtml(d.due || "")}"></td>
      <td><input class="cell-input" data-df="note"${dis} value="${escapeHtml(d.note || "")}"></td>
      <td>${ro ? `<span class="type-pill ${status[0]}">${escapeHtml(status[1])}</span>` : `<button type="button" class="type-pill ${status[0]}" data-debt-act="toggle">${escapeHtml(status[1])}</button>`}</td>
      <td class="align-end">${ro ? "" : `<button type="button" class="action-btn" data-debt-act="delete" title="${escapeHtml(t("remove"))}">⌫</button>`}</td></tr>`;
  };
  root.innerHTML = `
    <div class="stats-grid report-stats">
      <article class="stat-card">${L("owedToMe")}<strong>${money(total("owed_to_me"))} <small>${escapeHtml(cur())}</small></strong></article>
      <article class="stat-card">${L("iOwe")}<strong>${money(total("i_owe"))} <small>${escapeHtml(cur())}</small></strong></article>
      <article class="stat-card">${L("overdueCount")}<strong>${lateCount}</strong></article>
    </div>
    ${ro ? "" : `<article class="panel">
      <div class="panel-heading"><div>${L("addDebt", "h3")}${L("debtsFormDesc", "p")}</div></div>
      <div class="debt-form">
        <select id="debtKind"><option value="owed_to_me">${escapeHtml(t("owedToMe"))}</option><option value="i_owe">${escapeHtml(t("iOwe"))}</option></select>
        <input id="debtPerson" placeholder="${escapeHtml(t("personName"))}">
        <input id="debtAmount" type="number" min="0.01" step="0.01" placeholder="${escapeHtml(t("amount"))}">
        <input id="debtDue" type="date" aria-label="${escapeHtml(t("dueDate"))}" title="${escapeHtml(t("dueDate"))}">
        <input id="debtNote" placeholder="${escapeHtml(t("debtNote"))}">
        <button type="button" class="primary-btn" data-debt-act="add">＋</button>
      </div>
    </article>`}
    <article class="panel">
      <div class="quick-ranges">${filters.map(([k, label]) => `<button type="button" class="range-chip ${debtFilter === k ? "active" : ""}" data-debt-filter="${k}">${escapeHtml(t(label))}</button>`).join("")}</div>
      ${list.length ? `<div class="table-scroll"><table><thead><tr><th>${L("personName")}</th><th>${L("type")}</th><th>${L("amount")}</th><th>${L("dueDate")}</th><th>${L("debtNote")}</th><th></th><th></th></tr></thead><tbody>${list.map(row).join("")}</tbody></table></div>`
        : `<div class="empty-state" style="display:block">${L("noDebts")}</div>`}
    </article>`;
}
$("debtsRoot").addEventListener("click", (e) => {
  if (editMode) return;
  const filter = e.target.closest("[data-debt-filter]");
  if (filter) { debtFilter = filter.dataset.debtFilter; renderDebts(); return; }
  const btn = e.target.closest("[data-debt-act]");
  if (!btn) return;
  const act = btn.dataset.debtAct;
  if (act === "add") {
    const person = $("debtPerson").value.trim(), amount = Number($("debtAmount").value);
    if (!person || !(amount > 0)) { toast(t("invalid")); return; }
    debts.push({ id: uid(), kind: $("debtKind").value, person, amount, due: $("debtDue").value, note: $("debtNote").value.trim(), paid: false });
    saveDebts(); renderDebts(); toast(t("saved")); return;
  }
  const d = debts.find(x => x.id === btn.closest("tr")?.dataset.id);
  if (!d) return;
  if (act === "delete") {
    const index = debts.indexOf(d);
    debts.splice(index, 1); saveDebts(); renderDebts();
    toast(t("deleted"), { label: t("undo"), fn: () => { debts.splice(index, 0, d); saveDebts(); renderDebts(); } });
  } else if (act === "toggle") {
    d.paid = !d.paid; saveDebts(); renderDebts();
    if (d.paid) toast(t("debtPaidMsg"), { label: t("recordTx"), fn: async () => {
      try {
        await createTransaction({ type: d.kind === "owed_to_me" ? "income" : "expense", amount: d.amount, category: t("debtsCategory"), transaction_date: today, description: d.person });
        toast(t("saved")); await renderAll();
      } catch { toast(t("error")); }
    } });
  }
  syncEditable();
});
$("debtsRoot").addEventListener("change", (e) => {
  const field = e.target.dataset.df;
  if (!field) return;
  const d = debts.find(x => x.id === e.target.closest("tr")?.dataset.id);
  if (!d) return;
  d[field] = field === "amount" ? Number(e.target.value) || 0 : e.target.value;
  saveDebts(); renderDebts(); syncEditable();
});

document.querySelector(".export-btn").addEventListener("click", async (e) => {
  if ((useLocal || cloud) && !editMode) {
    e.preventDefault();
    try { exportCsv(useLocal ? localLoad() : await loadTransactions("")); } catch { toast(t("error")); }
  }
});

/* ============ USERS (admin only, cloud mode) ============ */
async function renderUsers() {
  const root = $("usersRoot");
  if (!root || !cloud || !isAdmin()) return;
  root.innerHTML = `<div class="empty-state" style="display:block">${escapeHtml(t("loading"))}</div>`;
  const [pr, txRows] = await Promise.all([
    sb.from("profiles").select("*").order("created_at"),
    fetchAllTx(new URLSearchParams()).catch(() => [])
  ]);
  if (pr.error) { root.innerHTML = `<div class="empty-state" style="display:block">${escapeHtml(t("error"))}</div>`; return; }
  const stats = {};
  txRows.forEach(r => { const k = r.owner || "none"; stats[k] ||= { n: 0, income: 0, expense: 0 }; stats[k].n++; stats[k][r.type] += Number(r.amount); });
  const perms = settings.permissions;
  const permList = [["addTransactions", "permAdd"], ["editOwn", "permEditOwn"], ["viewAll", "permViewAll"], ["viewDebts", "permViewDebts"], ["requireApproval", "permApproval"]];
  const rows = pr.data.map(u => {
    const me = u.id === currentUser.id, st = stats[u.id];
    const status = me ? `<span class="type-pill income">${escapeHtml(t("active"))}</span>`
      : u.active ? `<button type="button" class="type-pill income" data-user-active="0" title="${escapeHtml(t("clickToDisable"))}">${escapeHtml(t("active"))}</button>`
      : `<button type="button" class="type-pill pending" data-user-active="1">${escapeHtml(t("approve"))}</button>`;
    return `<tr data-uid="${u.id}" class="${u.active ? "" : "pending-row"}">
      <td><strong>${escapeHtml(u.full_name || "—")}</strong>${me ? ` <span class="role-pill user">${escapeHtml(t("you"))}</span>` : ""}</td>
      <td>${escapeHtml(u.email || "")}</td>
      <td><select class="mini-select" data-user-role ${me ? "disabled" : ""}><option value="user" ${u.role === "user" ? "selected" : ""}>${escapeHtml(t("roleUser"))}</option><option value="admin" ${u.role === "admin" ? "selected" : ""}>${escapeHtml(t("roleAdmin"))}</option></select></td>
      <td>${status}</td>
      <td>${st ? `${st.n} · +${money(st.income)} / −${money(st.expense)}` : "0"}</td>
      <td>${u.created_at ? dateFormat(u.created_at.slice(0, 10)) : ""}</td></tr>`;
  }).join("");
  root.innerHTML = `
    <article class="panel">${head("permissions", "permissionsDesc")}
      <div class="perm-grid">${permList.map(([k, label]) => `<label class="check-row"><input type="checkbox" data-perm="${k}" ${perms[k] ? "checked" : ""}>${L(label)}</label>`).join("")}</div>
      ${L("permNote", "small", "cat-hint")}
    </article>
    <article class="panel"><div class="panel-heading"><div>${L("accounts", "h3")}${L("accountsDesc", "p")}</div></div>
      <div class="table-scroll"><table><thead><tr><th>${L("userName")}</th><th>${L("email")}</th><th>${L("userRole")}</th><th>${L("userStatus")}</th><th>${L("userEntries")}</th><th>${L("userJoined")}</th></tr></thead><tbody>${rows}</tbody></table></div>
    </article>`;
}
$("usersRoot").addEventListener("change", async (e) => {
  const el = e.target;
  if (el.dataset.perm) { settings.permissions[el.dataset.perm] = el.checked; saveSettings(); toast(t("saved")); return; }
  if (el.matches("[data-user-role]")) {
    const { error } = await sb.from("profiles").update({ role: el.value }).eq("id", el.closest("tr").dataset.uid);
    toast(error ? (/at least one/i.test(error.message) ? t("lastAdmin") : t("error")) : t("updated"));
    renderUsers().then(syncEditable);
  }
});
$("usersRoot").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-user-active]");
  if (!b || editMode) return;
  const { error } = await sb.from("profiles").update({ active: b.dataset.userActive === "1" }).eq("id", b.closest("tr").dataset.uid);
  toast(error ? (/at least one/i.test(error.message) ? t("lastAdmin") : t("error")) : t("updated"));
  renderUsers().then(syncEditable);
});

/* ============ EMOJI PICKER (category icons) ============ */
const EMOJIS = "🛒 🏪 🏬 🌐 🤝 🔁 ↩️ 💰 💵 💳 🏦 📈 📉 📦 🚚 🏠 🏢 👥 👷 🛠️ 🔧 🧾 📣 📱 💻 🖨️ 💡 💧 🔥 ⛽ 🚗 🍔 ☕ 🧴 👕 👟 📚 🎁 🎉 ✈️ 🧹 🧰 🪑 🏷️ ⭐ ❤️ 📌 🗂️ 🧵 🎓 🩺 🐾".split(" ");
let emojiTarget = null;
function firstGrapheme(str) {
  const v = String(str || "").trim();
  if (!v) return "";
  if (window.Intl?.Segmenter) { for (const x of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(v)) return x.segment; }
  return Array.from(v)[0];
}
function openEmojiPicker(btn) {
  emojiTarget = { type: btn.dataset.type, i: Number(btn.dataset.i) };
  const pop = $("emojiPop");
  if (!$("emojiGrid").children.length) $("emojiGrid").innerHTML = EMOJIS.map(e => `<button type="button" data-emoji="${e}">${e}</button>`).join("");
  $("emojiCustom").value = "";
  pop.classList.remove("hidden");
  const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
  pop.style.top = (r.bottom + h + 12 > innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + "px";
}
function closeEmojiPicker() { $("emojiPop").classList.add("hidden"); emojiTarget = null; }
function setCategoryIcon(emoji) {
  if (!emojiTarget) return;
  const key = catKey(settings.categories[lang][emojiTarget.type][emojiTarget.i]);
  if (emoji) settings.categoryIcons[key] = emoji; else delete settings.categoryIcons[key];
  saveSettings(); closeEmojiPicker(); applySettings(); renderSettings(); syncEditable(); scheduleRefresh();
  toast(t("iconUpdated"));
}
$("emojiGrid").addEventListener("click", (e) => { const b = e.target.closest("[data-emoji]"); if (b) setCategoryIcon(b.dataset.emoji); });
$("emojiApply").addEventListener("click", () => { const g = firstGrapheme($("emojiCustom").value); if (g) setCategoryIcon(g); });
$("emojiCustom").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("emojiApply").click(); } });
$("emojiReset").addEventListener("click", () => setCategoryIcon(""));
document.addEventListener("click", (e) => {
  if (!$("emojiPop").classList.contains("hidden") && !e.target.closest("#emojiPop") && !e.target.closest("[data-action=pick-emoji]")) closeEmojiPicker();
});

/* ============ START ============ */
$("dateInput").value = today;
$("dashboardMonth").value = today.slice(0, 7);
function finishStart() {
  const note = document.querySelector(".side-note [data-i18n]");
  if (note) note.dataset.i18n = useLocal ? "localMode" : "databaseConnected";
  applyLanguage();
}
(async function start() {
  if (cloudConfigured) { await initCloud(); return; }   // accounts + roles (Supabase)
  await detectBackend();                                 // otherwise: your own server, or browser storage
  finishStart();
})();

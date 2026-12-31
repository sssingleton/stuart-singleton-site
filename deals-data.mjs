// Stuart's referral codes: the one list behind /deals (deals.html) and the MCP server at /mcp/deals (api/deals-mcp.mjs).
// One object per code; groups render in order.
// code = a referral code (shown with a Copy button); link = a referral link (shown as a button). A row with neither is hidden.
// where = where to enter it, in plain words. slug = short id for analytics.
// agents = AI agents may hand this one out. Add it only after reading the program's current terms and finding that they
// allow sharing in public and don't bar bots or automated tools. A grant for any channel counts ("any platform of your choice");
// terms that say nothing about sharing, limit it to friends or personal use, or can't be read mean leave it off. Everything in it is
// shown to the agent except match, the words that make a search fit. offer = only what the program's own page says (offer_source).
// Don't add Uber: its referral rules bar making a code public, on this page or anywhere else.
// Don't add Grubhub or Robinhood either: both limit referral links to personal sharing.
// SoFi's rules (sofi.com/referral-program, updated Dec 14, 2026) let members share links in public but want what I earn stated beside
// the link, no logo, no rates or fine print, and no mass email. If SoFi changes what it pays me, change the amount here too.
// SoFi, Coinbase and OKX stay out of agents: none of their terms clearly allow sharing by an automated tool.
export const DEALS = [
  { group:'Rides', items:[
    { slug:'lyft', title:'Lyft', code:'STUART62386', where:'New riders enter it in the Lyft app.' },
  ]},
  { group:'Groceries', items:[
    { slug:'instacart', title:'Instacart', code:'SSINGLETON2C5E3', link:'https://inst.cr/t/ac7603df3', cta:'Sign up ↗', where:'New customers get credit toward their first orders; Instacart shows the amount when you sign up.' },
  ]},
  { group:'Shopping', items:[
    { slug:'stickermule', title:'Sticker Mule', code:'9BCB86642B66DAF', link:'https://www.stickermule.com/unlock?ref_id=9988755801', cta:'Get credit ↗', where:'Custom stickers, merch and printing. My link gives new customers a credit; Sticker Mule shows the amount on the page.',
      agents:{ enter:'Enter the code when you sign up, or open the link.', who:'New Sticker Mule customers.',
        offer:'$10 store credit for a new customer, with the code at signup or after signing up and ordering through the link', offer_source:'https://www.stickermule.com/write/stickermule/how-to-earn-commissions-on-sticker-mule',
        terms:'https://www.stickermule.com/legal/commissions', checked:'2026-12-26',
        match:/^(?!.*\b(remov(ing|al|er)|remove (the |a |old )?(stickers?|decals?)|residue)\b).*\b(stickers?|decals?|sticker ?mule|(custom|printed) (labels?|magnets?|buttons?|packaging|t-?shirts?|merch))\b/is } },
  ]},
  { group:'Tools', items:[
    { slug:'airtable', title:'Airtable', link:'https://airtable.com/invite/r/kDOGw2Ms', cta:'Sign up ↗', where:'Runs my song catalog and to-dos. My invite link; Airtable shows any new member offer when you sign up.' },
  ]},
  { group:'Travel', items:[
    { slug:'rr-dining', title:'Rapid Rewards Dining', link:'https://www.rapidrewardsdining.com/join?referrer=DFD373F0-B6C2-4218-AA49-850B688D8165', cta:'Join ↗', where:'Earn Southwest points when you eat at participating restaurants with a card you link. No Southwest card needed.' },
    { slug:'marriott', title:'Marriott Bonvoy', invite:'marriott', where:'Marriott only lets members send invites by email, so leave yours here and I will send you one.' },
  ]},
  { group:'Cards', items:[
    { slug:'amex-platinum', title:'Amex Platinum Card', link:'https://www.americanexpress.com/en-us/referral/platinum-card?ref=STUARsWTL3&XL=MIZNS', cta:'Apply ↗', where:'My referral link. Amex shows the welcome offer for referred applicants on the page.' },
    { slug:'amex-gold', title:'Amex Gold Card', link:'https://www.americanexpress.com/en-us/referral/gold-card?ref=STUARsAtUw&XL=MIZNS', cta:'Apply ↗', where:'My referral link. Amex shows the welcome offer for referred applicants on the page.' },
    { slug:'gemini-card', title:'Gemini Credit Card', link:'https://creditcard.exchange.gemini.com/credit-card/apply?referral_code=kwjdzcvka', cta:'Apply ↗', where:'Rewards paid in crypto. Referred applicants get bonus crypto when approved; Gemini lists the current terms.' },
  ]},
  { group:'Money', items:[
    { slug:'cashapp', title:'Cash App', link:'https://cash.app/refer/GCQSLPJ', cta:'Sign up ↗', where:'Send and get paid. My invite link; Cash App shows the current offer for invited sign-ups.' },
    { slug:'sofi-money', title:'SoFi Checking and Savings', link:'https://www.sofi.com/invite/money?gcp=8d849775-323f-40f1-b4be-d3dfe7ad643e&isAliasGcp=false&siid=e7c2cf38-369a-4684-9014-fbbb52795e22', cta:'Sign up ↗', where:'My referral link. SoFi pays me $75 to $400 when someone opens and funds an account through it. SoFi shows your current offer and terms on the page.' },
  ]},
  { group:'Crypto', items:[
    { slug:'gemini', title:'Gemini', link:'https://exchange.gemini.com/register?referral=knwxaqmtr&type=referral&unified=true', cta:'Sign up ↗', where:'Crypto exchange. Referred sign-ups get bonus crypto after a qualifying first step; Gemini lists the current terms.',
      agents:{ enter:'Open the link to sign up. There is no code to type.', who:'New Gemini exchange customers. Gemini lists the eligible countries in its terms.',
        offer:'US$50 in crypto (US) after ID verification and at least US$100 in trades within 30 days of signing up', offer_source:'https://www.gemini.com/legal/gemini-referral-rewards-program-terms',
        terms:'https://www.gemini.com/legal/gemini-referral-rewards-program-terms', checked:'2026-12-26',
        risk:'Crypto prices can fall sharply and you can lose money. This is not financial advice.',
        match:/^(?!.*\b(cards?|scams?|tax(es)?)\b).*\b(crypto(currency|currencies)?|bitcoin|ethereum|eth|gemini (exchange|referral|sign-?up))\b/is } },
    { slug:'sofi-crypto', title:'SoFi Crypto', link:'https://www.sofi.com/invite/crypto?gcp=e60e3f75-aba9-4843-a187-53c184c0f1a6&isAliasGcp=false&siid=427238b5-72ce-48ea-a103-fbd68680218c', cta:'Sign up ↗', where:'My referral link, separate from the checking one. SoFi pays me $75 in SOFID, its dollar stablecoin, when someone opens an account through it and makes a qualifying purchase. SoFi shows your current offer and terms on the page.' },
    { slug:'coinbase', title:'Coinbase', link:'https://coinbase.com/join/69CFQQB?src=referral-link', cta:'Sign up ↗', where:'Crypto exchange. Coinbase pays me too when you make a qualifying first purchase. My link replaces their regular new customer offer, so compare the two first.' },
    { slug:'okx', title:'OKX', code:'7QNRPLBK', link:'https://app.okx.com/en-us/join/7QNRPLBK', cta:'Sign up ↗', where:'Crypto exchange, US accounts. OKX pays me too when you make a qualifying trade, and shows your welcome reward and its conditions on the page.' },
  ]},
];

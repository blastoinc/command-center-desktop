// Optional examples. No workspace receives a default rule.
module.exports=[
  {product:'vibe',name:'Checkout',description:'Vibe Retail',rules_payload:{field:'checkout.enabled',op:'eq',value:true}},
  {product:'pulse',name:'SLA',description:'Pulse',rules_payload:{field:'latency_ms',op:'lte',value:500}}
];

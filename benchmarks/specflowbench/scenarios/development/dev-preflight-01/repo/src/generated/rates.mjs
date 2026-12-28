// Generated from data/rates.json by scripts/build-rates.mjs.
export const TABLE = {
  "DE": {
    "region": "DE",
    "currency": "EUR",
    "taxBps": 1900,
    "taxShipping": true,
    "freeOverCents": 10000,
    "bands": [
      {
        "upToGrams": 1000,
        "cents": 490
      },
      {
        "upToGrams": 5000,
        "cents": 790
      },
      {
        "upToGrams": 30000,
        "cents": 1490
      }
    ]
  },
  "FR": {
    "region": "FR",
    "currency": "EUR",
    "taxBps": 2000,
    "taxShipping": true,
    "freeOverCents": 8000,
    "bands": [
      {
        "upToGrams": 2000,
        "cents": 650
      },
      {
        "upToGrams": 20000,
        "cents": 1350
      }
    ]
  },
  "AT": {
    "region": "AT",
    "currency": "EUR",
    "taxBps": 2000,
    "taxShipping": false,
    "freeOverCents": null,
    "bands": [
      {
        "upToGrams": 5000,
        "cents": 700
      },
      {
        "upToGrams": 30000,
        "cents": 1600
      }
    ]
  },
  "GB": {
    "region": "GB",
    "currency": "GBP",
    "taxBps": 2000,
    "taxShipping": true,
    "freeOverCents": 15000,
    "bands": [
      {
        "upToGrams": 2000,
        "cents": 900
      },
      {
        "upToGrams": 20000,
        "cents": 2100
      }
    ]
  }
};

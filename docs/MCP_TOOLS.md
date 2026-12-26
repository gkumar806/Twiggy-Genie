# Twiggy MCP Server — Tool Reference

Endpoint: `/mcp` (Streamable HTTP)  
Authentication: `Authorization: Bearer <USER_TOKEN>` (required on all requests)

All tools enforce per-user isolation using the authenticated `userId` derived from the Bearer token.

---

## 1. `search_restaurants`

- **Description**: Search restaurants using filters such as city, cuisine, diet compatibility, spice level, max price, minimum rating, and max delivery ETA.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "city": "string (optional)",
    "cuisine": "string (optional)",
    "query": "string (optional)",
    "diet": "veg | jain | eggetarian | nonveg (optional, defaults to user profile diet)",
    "maxPrice": "number (optional)",
    "minRating": "number (optional)",
    "maxEtaMinutes": "number (optional)",
    "spiceLevel": "mild | medium | spicy (optional)",
    "limit": "number (optional, default 10, max 25)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "restaurants": [
      {
        "id": "string",
        "name": "string",
        "city": "string",
        "cuisines": ["string"],
        "rating": "number",
        "isOpen": "boolean",
        "etaMinutes": "number",
        "averagePrice": "number"
      }
    ]
  }
  ```
- **Validation Rules**:
  - `diet` cannot be less restrictive than the authenticated user's profile diet.
  - Closed restaurants may be flagged `isOpen: false` (or filtered out when ordering).
- **Error Handling**: `401 Unauthorized` if token is missing/invalid; `400 Bad Request` on invalid filter types.

---

## 2. `get_menu`

- **Description**: Retrieve a restaurant's menu and dish details, including price, dietary flags, spice level, allergens, and availability.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "restaurantId": "string (required)",
    "dietFilter": "veg | jain | eggetarian | nonveg (optional)",
    "maxPrice": "number (optional)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "restaurant": {
      "id": "string",
      "name": "string",
      "isOpen": "boolean",
      "etaMinutes": "number"
    },
    "dishes": [
      {
        "id": "string",
        "name": "string",
        "price": "number",
        "dietType": "veg | jain | eggetarian | nonveg",
        "isJainFriendly": "boolean",
        "spiceLevel": "string",
        "allergens": ["string"],
        "allergenInfoKnown": "boolean",
        "isAvailable": "boolean"
      }
    ]
  }
  ```
- **Validation Rules**: `restaurantId` must exist.
- **Error Handling**: `404 Not Found` if restaurant does not exist.

---

## 3. `add_to_cart`

- **Description**: Add a dish and quantity to the authenticated user's cart. Enforces diet, allergen, restaurant open status, and dish availability guardrails in code.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "dishId": "string (required)",
    "quantity": "integer (required, >= 1)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "cart": {
      "id": "string",
      "restaurantId": "string",
      "items": [
        {
          "dishId": "string",
          "name": "string",
          "quantity": "integer",
          "unitPrice": "number",
          "lineTotal": "number"
        }
      ],
      "subtotal": "number",
      "itemCount": "integer"
    }
  }
  ```
- **Validation Rules**:
  - `quantity` must be a positive integer (`>= 1`).
  - Dish must exist and `isAvailable === true`.
  - Restaurant must have `isOpen === true`.
  - Dish diet must be compatible with user's diet (`jain` < `veg` < `eggetarian` < `nonveg`).
  - If user has allergens: dish must have known allergen info (`allergenInfoKnown === true`) and zero overlap with user's allergens.
- **Error Handling**:
  - `400/422` with explicit reason if diet violation, allergen conflict, missing allergen info, dish unavailable, or restaurant closed.

---

## 4. `view_cart`

- **Description**: Return the authenticated user's current cart and itemized totals.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {}
  ```
- **Output Schema**:
  ```json
  {
    "cart": {
      "id": "string | null",
      "restaurantId": "string | null",
      "restaurantName": "string | null",
      "items": [
        {
          "dishId": "string",
          "name": "string",
          "quantity": "integer",
          "unitPrice": "number",
          "lineTotal": "number"
        }
      ],
      "subtotal": "number",
      "deliveryFee": "number",
      "taxes": "number",
      "total": "number",
      "exceedsHighValueThreshold": "boolean"
    }
  }
  ```
- **Validation Rules**: Scoped strictly to `auth.userId`.
- **Error Handling**: `401 Unauthorized` if unauthenticated.

---

## 5. `preview_order`

- **Description**: Validate the authenticated user's cart against all guardrails and generate a single-use, time-limited `confirmationId` bound to the exact cart state.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "deliveryAddress": "string (optional, defaults to user profile address)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "confirmationId": "string",
    "expiresAt": "string (ISO-8601)",
    "restaurantName": "string",
    "items": [
      {
        "dishId": "string",
        "name": "string",
        "quantity": "integer",
        "unitPrice": "number",
        "lineTotal": "number"
      }
    ],
    "total": "number",
    "etaMinutes": "number",
    "requiresExtraConfirmation": "boolean (true if total > 2000)"
  }
  ```
- **Validation Rules**:
  - Cart must not be empty.
  - Restaurant must be open; all dishes must be available.
  - Re-verifies all diet and allergen rules.
  - Binds `confirmationId` to `userId`, `cartHash`, and `expiresAt`.
- **Error Handling**: `400/422` if cart is empty, restaurant closed, or guardrails fail.

---

## 6. `place_order`

- **Description**: Place an order using a valid, unexpired, unused `confirmationId` generated by `preview_order`.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "confirmationId": "string (required)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "order": {
      "id": "string",
      "status": "PLACED",
      "restaurantName": "string",
      "total": "number",
      "etaMinutes": "number",
      "createdAt": "string (ISO-8601)"
    }
  }
  ```
- **Validation Rules**:
  - `confirmationId` must exist and belong to `auth.userId`.
  - Must not be expired (`expiresAt > now`).
  - Must not have been used (`usedAt === null`); consumed atomically in a DB transaction to prevent race conditions.
  - Cart state hash must match the previewed `cartHash`.
  - Restaurant must still be open.
- **Error Handling**:
  - `400/404/409` for invalid, expired, already-used, cross-user, or stale-cart confirmation IDs.

---

## 7. `track_order`

- **Description**: Return the current lifecycle status of an order owned by the authenticated user.
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "orderId": "string (required)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "orderId": "string",
    "status": "PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED",
    "etaMinutes": "number",
    "updatedAt": "string (ISO-8601)"
  }
  ```
- **Validation Rules**: `order.userId === auth.userId`.
- **Error Handling**: `403 Forbidden` / `404 Not Found` if order belongs to another user or does not exist.

---

## 8. `cancel_order`

- **Description**: Cancel an eligible order owned by the authenticated user (e.g., while `PLACED` or `ACCEPTED`, before `PREPARING`/`OUT_FOR_DELIVERY`/`DELIVERED`).
- **Authentication**: Bearer token required.
- **Input Schema**:
  ```json
  {
    "orderId": "string (required)",
    "reason": "string (optional)"
  }
  ```
- **Output Schema**:
  ```json
  {
    "orderId": "string",
    "status": "CANCELLED",
    "cancelledAt": "string (ISO-8601)"
  }
  ```
- **Validation Rules**:
  - `order.userId === auth.userId`.
  - Order must be in a cancellable state (`PLACED` or `ACCEPTED`).
- **Error Handling**: `403/404` if not owned by user; `409 Conflict` if order is already past cancellation window or already cancelled.

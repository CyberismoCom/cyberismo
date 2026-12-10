{{#if cardKey}}
result({{cardKey}}).
{{else if cardKeys}}
{{#each cardKeys}}
result({{this}}).
{{/each}}
{{else}}
result(X) :- projectCard(X).
{{/if}}

% a helper term for display names

displayName(Card, (Card, Field), DisplayName) :-
    result(Card),
    fieldType(Field),
    field(Field, "displayName", DisplayName),
    field(Card, "cardType", CardType),
    not field((CardType, Field), "displayName", _).

displayName(Card, (Card, Field), DisplayName) :-
    result(Card),
    field(Card, "cardType", CardType),
    fieldType(Field),
    field((CardType, Field), "displayName", DisplayName).

% the second level includes every custom field of the card type;
% only the always and optionally visible ones carry visibility and index
% we include the card key in the key of the fields, because the same query is used
% when generating static sites for all project cards at the same time

resultField((Card, Field), "key", Field, "shortText") :-
    customField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).
resultField((Card, Field), "visibility", "always", "shortText") :-
    alwaysVisibleField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).

resultField((Card, Field), "visibility", "optional", "shortText") :-
    optionallyVisibleField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).

resultField((Card, Field), "index", Index, "integer") :-
    alwaysVisibleField(CardType, Field),
    field((CardType, Field), "index", Index),
    field(Card, "cardType", CardType),
    result(Card).

resultField((Card, Field), "index", Index, "integer") :-
    optionallyVisibleField(CardType, Field),
    field((CardType, Field), "index", Index),
    field(Card, "cardType", CardType),
    result(Card).

% hidden fields sort after the visible ones; the null visibility would sort them first
resultField((Card, Field), "isHidden", true, "boolean") :-
    customField(CardType, Field),
    field(Card, "cardType", CardType),
    not alwaysVisibleField(CardType, Field),
    not optionallyVisibleField(CardType, Field),
    result(Card).

resultField((Card, Field), "isHidden", false, "boolean") :-
    alwaysVisibleField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).

resultField((Card, Field), "isHidden", false, "boolean") :-
    optionallyVisibleField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).

resultField((Card, Field), "fieldDisplayName", DisplayName, "shortText") :-
    childResult(Card, (Card, Field), "fields"),
    result(Card),
    displayName(Card, (Card, Field), DisplayName).

resultField((Card, Field), "fieldDescription", Description, "shortText") :-
    childResult(Card, (Card, Field), "fields"),
    result(Card),
    field(Field, "description", Description).

resultField((Card, Field), "isCalculated", true, "boolean") :-
    result(Card),
    field(Card, "cardType", CardType),
    calculatedField(CardType, Field).

resultField((Card, Field), "isCalculated", false, "boolean") :-
    childResult(Card, (Card, Field), "fields"),
    result(Card),
    field(Card, "cardType", CardType),
    not calculatedField(CardType, Field).

resultField((Card, Field), "isOverridable", true, "boolean") :-
    result(Card),
    field(Card, "cardType", CardType),
    overridableField(CardType, Field).

resultField((Card, Field), "isOverridable", false, "boolean") :-
    childResult(Card, (Card, Field), "fields"),
    result(Card),
    field(Card, "cardType", CardType),
    not overridableField(CardType, Field).

% add dataType of field
resultField((Card, Field), "dataType", DataType, "shortText") :-
    childResult(Card, (Card, Field), "fields"),
    result(Card),
    field(Field, "dataType", DataType).

% add value
resultField((Card, Field), "value", Value, DataType) :-
    childResult(Card, (Card, Field), "fields"),
    dataType(Card, Field, DataType),
    field(Card, Field, Value).

% add the calculated value (shown as "Calculated value" in the UI)
resultField((Card, Field), "calculatedValue", Value, DataType) :-
    childResult(Card, (Card, Field), "fields"),
    dataType(Card, Field, DataType),
    fieldCalculated(Card, Field, Value).

% add the user's override value, if any
resultField((Card, Field), "overrideValue", Value, DataType) :-
    childResult(Card, (Card, Field), "fields"),
    dataType(Card, Field, DataType),
    fieldOverride(Card, Field, Value).

% display values of the enum and list values above; the query language looks
% them up by the name of the result field, which here is not the field type
resultField(((Card, Field), Name), "displayValue", DisplayValue, "shortText") :-
    childResult(Card, (Card, Field), "fields"),
    resultField((Card, Field), Name, Value, "enum"),
    field((Field, Value), "enumDisplayValue", DisplayValue).

resultField(((Card, Field), Name, Value), "displayValue", DisplayValue, "shortText") :-
    childResult(Card, (Card, Field), "fields"),
    resultField((Card, Field), Name, Value, "list"),
    field((Field, Value), "enumDisplayValue", DisplayValue).

% add cardTypeDisplayName
resultField(Card, "cardTypeDisplayName", DisplayName, "shortText") :-
    result(Card),
    field(Card, "cardType", CardType),
    field(CardType, "displayName", DisplayName).

% select only non-custom fields
select(1, "results", "cardType").
select(1, "results", "cardTypeDisplayName").
select(1, "results", "title").
select(1, "results", "key").
select(1, "results", "lastUpdated").
select(1, "results", "createdAt").
select(1, "results", "workflowState").
select(1, "results", "policyChecks").
select(1, "results", "links").
select(1, "results", "notifications").
select(1, "results", "deniedOperations").
select(1, "results", "labels").

childResultCollection(Card, "fields") :-
    result(Card).

childResult(Card, (Card, Field), "fields") :-
    customField(CardType, Field),
    field(Card, "cardType", CardType),
    result(Card).

% for enum fields, add enum values as child results:
select(3, "enumValues", "index").
select(3, "enumValues", "enumDisplayValue").
select(3, "enumValues", "enumDescription").
select(3, "enumValues", "enumValue").

childResult((Card, Field), (Field, EnumValue), "enumValues") :-
    enumValue(Field, EnumValue),
    childResult(Card, (Card, Field), "fields").

% "enumValue" is not a declared field type, so there is no dataType to look up.
resultField((Field, EnumValue), "enumValue", EnumValue, "shortText") :-
    enumValue(Field, EnumValue).

order(2, "fields", 1, "isHidden", "ASC").
order(2, "fields", 2, "visibility", "ASC").
order(2, "fields", 3, "index", "ASC").
order(2, "links", 1, "linkSource", "DESC").
order(3, "enumValues", 1, "index", "ASC").

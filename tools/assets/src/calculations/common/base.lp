%
% Common definitions for all Cards projects
%

% parent and ancestor
ancestor(A, C) :- parent(A, C), card(A), card(C).
ancestor(A, C) :- parent(A, C), card(A), template(C).
ancestor(A, C) :- parent(A, B), ancestor (B, C), card(A), card(B), card(C).
ancestor(A, C) :- parent(A, B), ancestor (B, C), card(A), card(B), template(C).

% if the card type is given, then it's a card
card(C) :- field(C, "cardType", _).

projectCard(C) :- card(C), field(C, "container", "project").
templateCard(C) :- card(C), field(C, "container", "template").

% data types for non-shortText default values

dataType(Card, "lastUpdated", "dateTime") :-
    field(Card, "lastUpdated", _).

dataType(Card, "createdAt", "dateTime") :-
    field(Card, "createdAt", _).

dataType(Connector, "lastSynchronised", "dateTime") :-
    field(Connector, "lastSynchronised", _).

dataType(Card, "progress", "integer") :-
    field(Card, "progress", _).

% enum values are keyed (FieldType, EnumValue); their index is an integer
dataType((Field, EnumValue), "index", "integer") :-
    enumValue(Field, EnumValue).

% add workflow state category as a calculated field for Cards
field(Card, "workflowStateCategory", Category) :-
    card(Card),
    field(Card, "workflowState", State),
    field(Card, "cardType", CardType),
    field(CardType, "workflow", Workflow),
    workflowState(Workflow, State, Category).

% app-relative path for navigating to a card, e.g. as an href in a graph view.
% Only project cards have one; template cards are viewed under /configuration.
field(Card, "urlPath", @concatenate("/workspaces/", ProjectPrefix, "/cards/", Card)) :-
    projectCard(Card),
    project(ProjectPrefix).


% data types of fields
dataType(Key, Field, DataType) :-
    field(Key, Field, _),
    fieldType(Field),
    field(Field, "dataType", DataType).

% descendants of hidden cards are hidden

hiddenInTreeView(Card) :-
    ancestor(Card, Ancestor),
    hiddenInTreeView(Ancestor).

% TODO: remove this compatibility rule, once content repositories have been updated (INTDEV-666)
field(Card, "progress", Progress) :- field(Card, "base/fieldTypes/progress", Progress).

% a failure that names no field has an empty field name
policyCheckFailure(Card, Category, Title, ErrorMessage, "") :-
    policyCheckFailure(Card, Category, Title, ErrorMessage).

% user-defined links are links
link(Source, Destination, LinkType) :- userLink(Source, Destination, LinkType).
link(Source, Destination, LinkType, LinkDescription) :- userLink(Source, Destination, LinkType, LinkDescription).

% if a link is not user-defined, then it is calculated
calculatedLink(Source, Destination, LinkType) :-
    link(Source, Destination, LinkType),
    not userLink(Source, Destination, LinkType).

calculatedLink(Source, Destination, LinkType, LinkDescription) :-
    link(Source, Destination, LinkType, LinkDescription),
    not userLink(Source, Destination, LinkType, LinkDescription).

% calculated fields with override support: a user override wins; otherwise the
% calculated value applies, but only for fields the card type declares calculated.
field(Card, Field, Value) :- fieldOverride(Card, Field, Value).

% The fieldCalculated -> field bridge is generated per field name by the data
% handler: a generic field/3 head here would make every `not field(...)` in every
% calculation undecidable at grounding time.

% warn when a scalar field ends up with conflicting values, e.g. a calculation
% still uses a field() head for an override-enabled field
% The conflict is derived separately from the message, so @concatenate runs
% once per actual conflict. The rule counts the values of the field. A
% self-join over field/3 is too costly when the values of a field are not
% known at grounding time, such as a progress value that a module computes
% from aggregates in a recursive part of the program. The self-join then
% grounds one rule for each pair of candidate values, which is millions of
% rules for a field with thousands of candidates. The count grounds one rule
% for each field of each card.
conflictingFieldValues(Card, Field) :-
    card(Card),
    dataType(Card, Field, DataType),
    DataType != "list",
    #count { Value : field(Card, Field, Value) } > 1.

notification(Card, "Fields", "Conflicting field values", @concatenate("Field ", Field, " has multiple values. If the field is calculated, make sure calculations use fieldCalculated instead of field.")) :-
    conflictingFieldValues(Card, Field).

#import "mac.h"

static NSDictionary *tree;
static NSMutableDictionary *editor;
static NSString *scenario;
static NSString *pendingDraft;
static NSTimeInterval visibleAt;

id slackApplication(void) {
    scenario = NSProcessInfo.processInfo.environment[@"CASE"];
    editor = [@{@"AXRole": @"AXTextArea", @"AXWindow": @"window", @"AXValue": @"",
                @"AXDescription": @"O'Brien / \"雑談\" にメッセージを送信", @"AXChildren": @[@"private"]} mutableCopy];
    BOOL background = [scenario hasPrefix:@"bg"];
    if ([scenario isEqual:@"draft"] || [scenario isEqual:@"bgDraft"]) editor[@"AXValue"] = @"既存の下書き";
    if ([scenario hasPrefix:@"bgQuill"]) {
        editor[@"AXDOMClassList"] = @[ @"ql-editor", @"ql-blank" ];
        editor[@"AXValue"] = @"\n";
        if ([scenario isEqual:@"bgQuillNewline"]) editor[@"AXDOMClassList"] = @[ @"ql-editor" ];
        if ([scenario isEqual:@"bgQuillText"]) editor[@"AXValue"] = @"下書き\n";
    }
    if ([scenario isEqual:@"missing"]) [editor removeObjectForKey:@"AXValue"];
    if ([scenario isEqual:@"search"]) editor[@"AXRole"] = @"AXTextField";
    if ([scenario isEqual:@"other"]) editor[@"AXWindow"] = @"otherWindow";
    NSMutableDictionary *app = background ? [@{@"AXMainWindow": @"window", @"AXFrontmost": @NO} mutableCopy]
                                          : [@{@"AXFocusedWindow": @"window", @"AXFrontmost": @YES,
                                               @"AXFocusedUIElement": @"editor"} mutableCopy];
    NSArray *children = @[@"messages", @"search", @"editor"];
    if ([scenario isEqual:@"bgAmbiguous"] || [scenario isEqual:@"bgLabelError"]) {
        app[@"AXFocusedUIElement"] = @"editor";
        children = [children arrayByAddingObject:@"thread"];
    }
    if ([scenario isEqual:@"bgIncomplete"]) children = [children arrayByAddingObject:@"unavailable"];
    if ([scenario isEqual:@"bgOther"]) editor[@"AXWindow"] = @"otherWindow";
    if ([scenario isEqual:@"unfocused"]) [app removeObjectForKey:@"AXFocusedUIElement"];
    if ([scenario isEqual:@"bgNoWindow"]) {
        app[@"AXRole"] = @"AXApplication";
        app[@"AXMainWindow"] = @"slack";
        app[@"AXFocusedWindow"] = @"slack";
    }
    BOOL channel = [scenario hasPrefix:@"bgChannel"];
    BOOL scoped = [scenario hasPrefix:@"bgWorkspace"] || channel;
    if (scoped) children = [children arrayByAddingObject:@"teams"];
    NSMutableDictionary *first = [@{@"AXRole": @"AXRadioButton", @"AXWindow": @"window",
        @"AXDOMClassList": @[@"p-team_sidebar__item"], @"AXTitle": @"First", @"AXSelected": @YES, @"AXEnabled": @YES} mutableCopy];
    if ([scenario isEqual:@"bgWorkspaceSuffix"]) first[@"AXTitle"] = @"First - 第二 Team";
    NSString *initialTitle = [NSString stringWithFormat:@"雑談 - %@ - Slack", first[@"AXTitle"]];
    NSMutableDictionary *second = [first mutableCopy];
    second[@"AXTitle"] = [scenario isEqual:@"bgWorkspaceDuplicate"] ? @"First" : @"第二 Team";
    second[@"AXSelected"] = @NO;
    if ([scenario isEqual:@"bgWorkspaceDisabled"]) second[@"AXEnabled"] = @NO;
    if ([scenario isEqual:@"bgWorkspaceReady"] || [scenario isEqual:@"bgWorkspaceMoved"] ||
        [scenario isEqual:@"bgWorkspaceStale"]) {
        first[@"AXSelected"] = @NO;
        second[@"AXSelected"] = @YES;
        if (![scenario isEqual:@"bgWorkspaceStale"]) {
            initialTitle = @"開発 - 第二 Team - Slack";
            editor[@"AXDescription"] = @"Message #dev";
        }
    }
    if (channel) {
        initialTitle = @"雑談 (Channel) - First - Slack";
        editor[@"AXDescription"] = [scenario isEqual:@"bgChannelStale"] ? @"Message to 雑談-other" : @"Message to 雑談";
        if ([scenario isEqual:@"bgChannelDraft"]) editor[@"AXValue"] = @"既存の下書き";
        if ([scenario isEqual:@"bgChannelUnread"]) initialTitle = @"* 雑談 (Channel) - First - 3 new items - Slack";
        if ([scenario isEqual:@"bgChannelJapanese"]) editor[@"AXDescription"] = @"#雑談 へのメッセージ";
        children = @[@"teams", @"sidebar", @"pane", @"editor"];
        if ([scenario isEqual:@"bgChannelOldHeader"]) children = [children arrayByAddingObject:@"oldHeader"];
    }
    tree = @{@"slack": app,
             @"window": [@{@"AXTitle": scoped ? initialTitle : @"雑談 | Workspace",
                           @"AXRole": @"AXWindow", @"AXChildren": children} mutableCopy],
             @"teams": @{@"AXRole": @"AXTabGroup", @"AXDOMClassList": @[@"p-team_sidebar__teams"],
                         @"AXChildren": @[@"team1", @"team2", @"add"]},
             @"team1": first, @"team2": second, @"add": @{@"AXRole": @"AXPopUpButton", @"AXTitle": @"Add"},
             @"search": @{@"AXRole": @"AXTextField", @"AXValue": @"private search", @"AXChildren": @[@"private"]},
             @"thread": @{@"AXRole": @"AXTextArea", @"AXWindow": @"window", @"AXValue": @"", @"AXTitle": @"Message #thread"},
             @"messages": @{@"AXRole": @"AXList", @"AXChildren": @[@"first", @"second"]},
             @"first": @{@"AXRole": @"AXStaticText", @"AXValue": @"こんにちは"},
             @"second": @{@"AXRole": @"AXStaticText", @"AXValue": @"quote: \"\n続き"},
             @"private": @{@"AXRole": @"AXStaticText", @"AXValue": @"private input"}, @"editor": editor};
    if (channel) {
        NSMutableDictionary *nodes = [tree mutableCopy];
        nodes[@"sidebar"] = [@{@"AXRole": @"AXGroup", @"AXChildren": @[@"filter", @"row", @"otherRow"]} mutableCopy];
        if ([scenario isEqual:@"bgChannelHidden"]) nodes[@"sidebar"][@"AXChildren"] = @[@"filter", @"row"];
        nodes[@"filterHeader"] = @{@"AXDOMClassList": @[@"p-sidebar_text_filter_input_header"]};
        nodes[@"filter"] = [@{@"AXRole": @"AXTextField", @"AXDOMClassList": @[@"c-filter_input__input"],
            @"AXParent": @"filterHeader", @"AXWindow": @"window",
            @"AXValue": ([scenario isEqual:@"bgChannelBusy"] || [scenario isEqual:@"bgChannelDM"]) ? @"my search" : @""} mutableCopy];
        nodes[@"oldHeader"] = @{@"AXRole": @"AXButton", @"AXDOMClassList": @[@"p-view_header__big_button--channel"],
                                @"AXTitle": @"Channel details for #開発"};
        nodes[@"body"] = @{@"AXDOMClassList": @[@"p-workspace__primary_view_body"]};
        nodes[@"pane"] = [@{@"AXRole": @"AXGroup", @"AXDOMClassList": @[@"p-message_pane"],
                            @"AXParent": @"body", @"AXChildren": @[@"first"]} mutableCopy];
        nodes[@"row"] = @{@"AXRole": @"AXRow", @"AXDOMIdentifier": @"C12345678",
            @"AXDOMClassList": @[@"p-channel_sidebar__static_list__item", @"p-channel_sidebar__static_list__item--selected"],
            @"AXChildren": @[@"group"]};
        nodes[@"otherRow"] = [@{@"AXRole": @"AXRow", @"AXDOMIdentifier": [scenario isEqual:@"bgChannelDM"] ? @"D12345678" : @"C98765432",
            @"AXDOMClassList": @[@"p-channel_sidebar__static_list__item"], @"AXChildren": @[@"otherGroup"]} mutableCopy];
        nodes[@"group"] = @{@"AXRole": @"AXGroup", @"AXWindow": @"window", @"AXDOMClassList": @[@"p-channel_sidebar__channel"],
                            @"AXChildren": @[@"name"]};
        nodes[@"otherGroup"] = @{@"AXRole": @"AXGroup", @"AXWindow": @"window", @"AXDOMClassList": @[@"p-channel_sidebar__channel"],
                                 @"AXChildren": @[@"otherName"]};
        nodes[@"name"] = @{@"AXRole": @"AXStaticText", @"AXValue": @"雑談"};
        nodes[@"otherName"] = @{@"AXRole": @"AXStaticText", @"AXValue": [scenario isEqual:@"bgChannelDuplicate"] ? @"雑談" : @"開発"};
        tree = nodes;
    }
    return @"slack";
}

id checkedAttribute(id element, NSString *name, BOOL *failed) {
    if (([scenario isEqual:@"bgLabelError"] && [element isEqual:@"thread"] && [name isEqual:@"AXTitle"]) ||
        ([scenario isEqual:@"bgChildrenError"] && [element isEqual:@"messages"] && [name isEqual:@"AXChildren"])) {
        if (failed) *failed = YES;
        return nil;
    }
    if ([scenario isEqual:@"bgWorkspaceSuffix"] && [element isEqual:@"window"] &&
        [name isEqual:@"AXTitle"] && [tree[@"team2"][@"AXSelected"] boolValue] &&
        NSProcessInfo.processInfo.systemUptime >= visibleAt) {
        tree[@"window"][@"AXTitle"] = @"開発 - 第二 Team - Slack";
        editor[@"AXDescription"] = @"Message #dev";
    }
    if ([scenario isEqual:@"bgChannelHidden"] && [element isEqual:@"pane"] && [name isEqual:@"AXChildren"] &&
        NSProcessInfo.processInfo.systemUptime < visibleAt) return @[];
    if (pendingDraft && [element isEqual:@"editor"] && [name isEqual:@"AXValue"] &&
        NSProcessInfo.processInfo.systemUptime >= visibleAt) {
        editor[@"AXValue"] = pendingDraft;
        pendingDraft = nil;
    }
    return element ? tree[element][name] : nil;
}
BOOL pressElement(id tab) {
    if ([scenario hasPrefix:@"bgChannel"]) {
        if (![tab isEqual:@"otherGroup"] || !([scenario isEqual:@"bgChannel"] || [scenario isEqual:@"bgChannelHidden"])) abort();
        tree[@"window"][@"AXTitle"] = @"開発 (Channel) - First - Slack";
        tree[@"otherRow"][@"AXDOMClassList"] = @[@"p-channel_sidebar__static_list__item", @"p-channel_sidebar__static_list__item--selected"];
        tree[@"pane"][@"AXChildren"] = @[@"second"];
        visibleAt = NSProcessInfo.processInfo.systemUptime + 0.4;
        editor[@"AXDescription"] = @"Message to 開発";
        return YES;
    }
    if ([scenario isEqual:@"bgWorkspaceNoPress"]) abort();
    if (![tab isEqual:@"team2"] || ![tree[tab][@"AXEnabled"] boolValue] || [tree[tab][@"AXSelected"] boolValue]) abort();
    if ([scenario isEqual:@"bgWorkspaceFailed"]) return NO;
    tree[@"team1"][@"AXSelected"] = @NO;
    tree[@"team2"][@"AXSelected"] = @YES;
    if ([scenario isEqual:@"bgWorkspaceSuffix"]) {
        visibleAt = NSProcessInfo.processInfo.systemUptime + 0.3;
        return YES;
    }
    tree[@"window"][@"AXTitle"] = @"開発 - 第二 Team - Slack";
    editor[@"AXDescription"] = @"Message #dev";
    return YES;
}

BOOL canSetValue(id element) {
    if ([element isEqual:@"filter"]) return YES;
    if ([scenario isEqual:@"changed"]) editor[@"AXDescription"] = @"Message #other";
    if ([scenario isEqual:@"bgWorkspaceMoved"]) tree[@"team2"][@"AXSelected"] = @NO;
    if ([scenario isEqual:@"bgActivated"]) tree[@"slack"][@"AXFrontmost"] = @YES;
    return [element isEqual:@"editor"] && ![scenario isEqual:@"readonly"];
}
AXError setValue(id element, NSString *value) {
    if ([element isEqual:@"filter"]) {
        if (![scenario isEqual:@"bgChannelHidden"] || (value.length && ![value isEqual:@"開発"])) abort();
        tree[@"filter"][@"AXValue"] = value;
        tree[@"sidebar"][@"AXChildren"] = @[@"filter", @"otherRow"];
        if (!value.length) fprintf(stderr, "sidebar filter cleared\n");
        return kAXErrorSuccess;
    }
    if (![element isEqual:@"editor"]) abort();
    puts(value.UTF8String);
    if ([scenario isEqual:@"uncertain"]) return kAXErrorCannotComplete;
    if ([scenario hasPrefix:@"bgDelayed"]) {
        pendingDraft = value;
        visibleAt = NSProcessInfo.processInfo.systemUptime + 1.2;
        return [scenario isEqual:@"bgDelayedTimeout"] ? kAXErrorCannotComplete : kAXErrorSuccess;
    }
    editor[@"AXValue"] = value;
    if ([scenario isEqual:@"switched"]) editor[@"AXWindow"] = @"otherWindow";
    return kAXErrorSuccess;
}

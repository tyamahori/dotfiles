#import "mac.h"

static uint8_t errorMessage(const char *reason) {
    fprintf(stderr, "slack-app: %s\n", reason);
    return 1;
}

static NSString *stringAttr(id element, NSString *name) {
    id value = attribute(element, name);
    return [value isKindOfClass:NSString.class] ? value : nil;
}

static id currentWindow(id app) {
    id window = attribute(app, @"AXFocusedWindow");
    if (![stringAttr(window, @"AXRole") isEqual:@"AXWindow"]) window = attribute(app, @"AXMainWindow");
    return [stringAttr(window, @"AXRole") isEqual:@"AXWindow"] ? window : nil;
}

static NSString *messageLabel(id editor, BOOL *failed) {
    for (NSString *key in @[@"AXDescription", @"AXTitle", @"AXPlaceholderValue"]) {
        NSString *s = checkedAttribute(editor, key, failed);
        if (failed && *failed) return nil;
        if (![s isKindOfClass:NSString.class]) continue;
        if (([s hasPrefix:@"Message "] && s.length > 8) || [s containsString:@"にメッセージ"] ||
            [s containsString:@"へメッセージ"] || [s containsString:@"へのメッセージ"]) return s;
    }
    return nil;
}

static NSString *composerLabel(id editor) {
    return [stringAttr(editor, @"AXRole") isEqualToString:@"AXTextArea"] ? messageLabel(editor, NULL) : nil;
}

static NSString *draftValue(id editor) {
    // Slack's empty Quill paragraph appears as one LF in the accessibility tree.
    NSArray *classes = attribute(editor, @"AXDOMClassList");
    NSString *value = stringAttr(editor, @"AXValue");
    if ([value isEqualToString:@"\n"] && [classes isKindOfClass:NSArray.class] &&
        [classes containsObject:@"ql-editor"] && [classes containsObject:@"ql-blank"]) return @"";
    return value;
}

static BOOL stillCurrent(id app, id window, NSString *title) {
    return [window isEqual:currentWindow(app)] && [title isEqualToString:stringAttr(window, @"AXTitle")];
}

static BOOL inBackground(id app) {
    return [attribute(app, @"AXFrontmost") isEqual:@NO];
}

static BOOL matches(id app, id window, id editor, NSString *title, NSString *label, BOOL background, id tab) {
    return stillCurrent(app, window, title) && (!tab || [attribute(tab, @"AXSelected") isEqual:@YES]) &&
        background == inBackground(app) &&
        (background || [editor isEqual:attribute(app, @"AXFocusedUIElement")]) &&
        [window isEqual:attribute(editor, @"AXWindow")] && [label isEqualToString:composerLabel(editor)];
}

static BOOL hasClass(id element, NSString *name) {
    NSArray *classes = attribute(element, @"AXDOMClassList");
    return [classes isKindOfClass:NSArray.class] && [classes containsObject:name];
}

static NSString *rowName(id row) {
    if (!hasClass(row, @"p-channel_sidebar__static_list__item")) return nil;
    NSString *key = stringAttr(row, @"AXDOMIdentifier");
    if (![key hasPrefix:@"C"] && ![key hasPrefix:@"G"]) return nil;
    id group = [attribute(row, @"AXChildren") firstObject];
    if (!hasClass(group, @"p-channel_sidebar__channel")) return nil;
    // AXTitle may also include a participant count or an unread badge.
    id text = [attribute(group, @"AXChildren") firstObject];
    return [stringAttr(text, @"AXRole") isEqual:@"AXStaticText"] ? stringAttr(text, @"AXValue") : nil;
}

@interface ChannelView : NSObject
@property(nonatomic, copy) NSString *name;
@property(nonatomic, strong) id row;
@property(nonatomic, strong) id filter;
@property(nonatomic, strong) id pane;
@property(nonatomic) BOOL ambiguous;
@property(nonatomic, copy) NSString *header;
@end

@implementation ChannelView
- (void)observe:(id)node role:(NSString *)role {
    if ([role isEqual:@"AXRow"] && [self.name isEqual:rowName(node)]) {
        if (self.row) self.ambiguous = YES;
        self.row = node;
    } else if ([role isEqual:@"AXTextField"] && hasClass(node, @"c-filter_input__input") &&
               hasClass(attribute(node, @"AXParent"), @"p-sidebar_text_filter_input_header")) {
        self.filter = node;
    } else if ([role isEqual:@"AXGroup"] && hasClass(node, @"p-message_pane") &&
               hasClass(attribute(node, @"AXParent"), @"p-workspace__primary_view_body")) {
        self.pane = node;
    } else if ([role isEqual:@"AXButton"] && hasClass(node, @"p-view_header__big_button--channel")) {
        self.header = stringAttr(node, @"AXTitle");
    }
}
@end

// Keep the AX order. Never collect the values of arbitrary input fields.
static BOOL collect(id node, NSMutableArray *text, NSMutableArray *editors, NSMutableArray *tabs, ChannelView *channel, NSUInteger depth,
                    NSUInteger *remaining, NSTimeInterval deadline) {
    if (depth > 100 || !*remaining || NSProcessInfo.processInfo.systemUptime > deadline) return NO;
    --*remaining;
    NSString *role = stringAttr(node, @"AXRole");
    if (!role) return NO;
    if (channel) [channel observe:node role:role];
    if ([role isEqualToString:@"AXStaticText"]) {
        if (!text) return YES;
        NSString *value = stringAttr(node, @"AXValue");
        if (value.length) [text addObject:value];
        return YES;
    }
    BOOL failed = NO;
    if ([role isEqualToString:@"AXTextArea"]) {
        if (editors && messageLabel(node, &failed)) [editors addObject:node];
        return !failed;
    }
    if ([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"]) return YES;
    id children = checkedAttribute(node, @"AXChildren", &failed);
    if (failed || (children && ![children isKindOfClass:NSArray.class])) return NO;
    if (tabs && [role isEqual:@"AXTabGroup"] && [attribute(node, @"AXDOMClassList") containsObject:@"p-team_sidebar__teams"]) {
        for (id child in children) {
            NSString *childRole = stringAttr(child, @"AXRole");
            if (!childRole) return NO;
            if (![childRole isEqual:@"AXRadioButton"]) continue;
            if (![attribute(child, @"AXDOMClassList") containsObject:@"p-team_sidebar__item"] ||
                !stringAttr(child, @"AXTitle").length) return NO;
            [tabs addObject:child];
        }
        return YES;
    }
    for (id child in children) {
        if (!collect(child, text, editors, tabs, channel, depth + 1, remaining, deadline)) return NO;
        if (tabs.count) break;
    }
    return YES;
}

// Slack can retain stale focus while inactive. Never guess between a channel and a thread.
static id findEditor(id app, id window, BOOL background, NSMutableArray *text) {
    NSMutableArray *editors = background ? [NSMutableArray array] : nil;
    if (text || background) {
        NSUInteger remaining = 12000;
        if (!collect(window, text, editors, nil, nil, 0, &remaining, NSProcessInfo.processInfo.systemUptime + 10)) {
            [text removeAllObjects];
            return nil;
        }
    }
    if (background) return editors.count == 1 ? editors.firstObject : nil;
    return attribute(app, @"AXFocusedUIElement");
}

static NSString *utf8(const uint8_t *bytes, size_t count) {
    return [[NSString alloc] initWithBytes:bytes length:count encoding:NSUTF8StringEncoding];
}

static uint8_t outputJSON(id result) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
    if (!data || fwrite(data.bytes, 1, data.length, stdout) != data.length || putchar('\n') == EOF || fflush(stdout))
        return errorMessage("could not output JSON");
    return 0;
}

static NSArray *workspaceTabs(id window) {
    NSMutableArray *tabs = [NSMutableArray array];
    NSUInteger remaining = 12000;
    if (!window || !collect(window, nil, nil, tabs, nil, 0, &remaining, NSProcessInfo.processInfo.systemUptime + 5))
        return nil;
    return tabs;
}

// Slack's native Workspace menu stops at nine. The sidebar exposes all signed-in tabs.
static id uniqueTab(id window, NSString *name) {
    id target = nil;
    for (id tab in workspaceTabs(window)) {
        if (![name isEqual:stringAttr(tab, @"AXTitle")]) continue;
        if (target) return nil;
        target = tab;
    }
    return target;
}

static BOOL workspaceTitle(NSString *title, NSString *name) {
    if (!title || !name.length) return NO;
    if ([title hasSuffix:[NSString stringWithFormat:@" - %@ - Slack", name]]) return YES;
    NSRange counter = [title rangeOfString:@" - [0-9]+ new items? - Slack$" options:NSRegularExpressionSearch];
    return counter.location != NSNotFound &&
           [[title substringToIndex:counter.location] hasSuffix:[@" - " stringByAppendingString:name]];
}

static id selectWorkspace(id app, id window, NSString *name) {
    id tab = uniqueTab(window, name);
    NSNumber *selected = attribute(tab, @"AXSelected");
    if (![selected isKindOfClass:NSNumber.class] || ![window isEqual:attribute(tab, @"AXWindow")] ||
        ![window isEqual:currentWindow(app)]) {
        errorMessage("workspace unavailable or ambiguous; show the workspace sidebar and run workspace list");
        return nil;
    }
    NSString *previousTitle = nil;
    if (!selected.boolValue) {
        previousTitle = stringAttr(window, @"AXTitle");
        if (!previousTitle.length || ![attribute(tab, @"AXEnabled") isEqual:@YES] || ![name isEqual:stringAttr(tab, @"AXTitle")] ||
            !pressElement(tab)) {
            errorMessage("could not select workspace; check Slack before retrying");
            return nil;
        }
    }
    // The sidebar can update before the conversation and window title catch up.
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 30;
    do {
        if (![window isEqual:currentWindow(app)]) break;
        NSString *title = stringAttr(window, @"AXTitle");
        if (![title isEqual:previousTitle] && workspaceTitle(title, name)) {
            // A switch can replace the sidebar. Reacquire it only when the title is ready.
            if (previousTitle || ![attribute(tab, @"AXSelected") isEqual:@YES]) tab = uniqueTab(window, name);
            if ([window isEqual:attribute(tab, @"AXWindow")] && [attribute(tab, @"AXSelected") isEqual:@YES] &&
                [name isEqual:stringAttr(tab, @"AXTitle")] && stillCurrent(app, window, title)) return tab;
        }
        [NSThread sleepForTimeInterval:0.2];
    } while (NSProcessInfo.processInfo.systemUptime < deadline);
    errorMessage("workspace switch not confirmed; inspect Slack before retrying");
    return nil;
}

uint8_t slack_workspace(const uint8_t *bytes, size_t size) {
    @autoreleasepool {
        id app = slackApplication();
        if (!app) return 1;
        id window = currentWindow(app);
        if (!window) return errorMessage("Slack window unavailable; open the main Slack window and retry");
        if (size) return selectWorkspace(app, window, utf8(bytes, size)) ? 0 : 1;
        NSMutableArray *result = [NSMutableArray array];
        for (id tab in workspaceTabs(window)) {
            NSString *name = stringAttr(tab, @"AXTitle");
            id selected = attribute(tab, @"AXSelected");
            if (!name.length || ![selected isKindOfClass:NSNumber.class]) return errorMessage("workspace list changed; retry");
            [result addObject:@{@"name": name, @"current": @([selected boolValue])}];
        }
        if (!result.count || ![window isEqual:currentWindow(app)])
            return errorMessage("open Slack and show the workspace sidebar");
        return outputJSON(result);
    }
}

static NSString *channelName(const uint8_t *bytes, size_t size) {
    NSString *name = utf8(bytes, size);
    if ([name hasPrefix:@"#"]) name = [name substringFromIndex:1];
    if (!name.length || [name containsString:@"#"] || [name hasPrefix:@"--"] ||
        [name rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound ||
        [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    return name;
}

static ChannelView *channelView(id window, NSString *name) {
    ChannelView *view = [ChannelView new];
    view.name = name;
    NSUInteger remaining = 12000;
    if (!collect(window, nil, nil, nil, view, 0, &remaining, NSProcessInfo.processInfo.systemUptime + 5) ||
        view.ambiguous) return nil;
    return view;
}

static BOOL channelOpen(ChannelView *view, NSString *title) {
    if (!view.pane || (view.row && !hasClass(view.row, @"p-channel_sidebar__static_list__item--selected"))) return NO;
    NSString *prefix = @"Channel details for #";
    if ([view.header hasPrefix:prefix]) {
        if (![view.header isEqual:[prefix stringByAppendingString:view.name]]) return NO;
    } else if (!view.row && ![view.header isEqual:view.name] &&
               ![view.header isEqual:[@"#" stringByAppendingString:view.name]]) return NO;
    if ([title hasPrefix:@"* "]) title = [title substringFromIndex:2];
    return [title hasPrefix:[view.name stringByAppendingString:@" (Channel) - "]] ||
           [title hasPrefix:[view.name stringByAppendingString:@" (チャンネル) - "]];
}

static BOOL channelComposer(NSString *name, NSString *label) {
    if ([label isEqual:[@"Message to " stringByAppendingString:name]] ||
        [label isEqual:[@"Message #" stringByAppendingString:name]] ||
        [label isEqual:[@"Message to #" stringByAppendingString:name]]) return YES;
    if ([label hasPrefix:@"#"]) label = [label substringFromIndex:1];
    if (![label hasPrefix:[name stringByAppendingString:@" "]]) return NO;
    NSString *suffix = [label substringFromIndex:name.length + 1];
    return [suffix hasPrefix:@"にメッセージ"] || [suffix hasPrefix:@"へメッセージ"] || [suffix hasPrefix:@"へのメッセージ"];
}

static BOOL channelContext(id app, id window, id tab) {
    return [window isEqual:currentWindow(app)] && [attribute(tab, @"AXSelected") isEqual:@YES] &&
           workspaceTitle(stringAttr(window, @"AXTitle"), stringAttr(tab, @"AXTitle"));
}

static id currentTab(id window) {
    id selected = nil;
    for (id tab in workspaceTabs(window)) {
        if (![attribute(tab, @"AXSelected") isEqual:@YES]) continue;
        if (selected) return nil;
        selected = tab;
    }
    return selected;
}

static ChannelView *openChannel(id app, id window, id tab, NSString *name) {
    if (!channelContext(app, window, tab)) return nil;
    ChannelView *view = channelView(window, name);
    if (!view || channelOpen(view, stringAttr(window, @"AXTitle"))) return view;

    // Virtualized or collapsed rows may only appear after filtering the Home sidebar.
    id filter = nil;
    if (!view.row) {
        filter = view.filter;
        if (!filter || ![window isEqual:attribute(filter, @"AXWindow")] || !canSetValue(filter) ||
            ![stringAttr(filter, @"AXValue") isEqual:@""] || !channelContext(app, window, tab)) return nil;
        setValue(filter, name);
        NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 3;
        do {
            [NSThread sleepForTimeInterval:0.1];
            if ([name isEqual:stringAttr(filter, @"AXValue")]) {
                view = channelView(window, name);
                if (view.row) break;
            }
        } while (NSProcessInfo.processInfo.systemUptime < deadline);
    }

    id group = [attribute(view.row, @"AXChildren") firstObject];
    BOOL pressed = group && channelContext(app, window, tab) && [window isEqual:attribute(group, @"AXWindow")] &&
                   [name isEqual:rowName(view.row)] && (!filter || [name isEqual:stringAttr(filter, @"AXValue")]) &&
                   pressElement(group);
    if (filter) {
        NSString *value = stringAttr(filter, @"AXValue");
        if ([name isEqual:value] && [window isEqual:attribute(filter, @"AXWindow")]) {
            setValue(filter, @"");
            NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 1;
            while ([name isEqual:(value = stringAttr(filter, @"AXValue"))] && NSProcessInfo.processInfo.systemUptime < deadline)
                [NSThread sleepForTimeInterval:0.05];
        }
        if (![value isEqual:@""]) {
            errorMessage("Slack sidebar filter changed or could not be cleared; inspect Slack");
            return nil;
        }
    }
    if (!pressed) return nil;
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 10;
    do {
        [NSThread sleepForTimeInterval:0.15];
        if (!channelContext(app, window, tab)) return nil;
        view = channelView(window, name);
        if (channelOpen(view, stringAttr(window, @"AXTitle"))) return view;
    } while (NSProcessInfo.processInfo.systemUptime < deadline);
    return nil;
}

uint8_t slack_read(const uint8_t *workspace, size_t workspaceSize, const uint8_t *channel, size_t channelSize) {
    @autoreleasepool {
        id app = slackApplication();
        if (!app) return 1;
        id window = currentWindow(app);
        if (!window) return errorMessage("Slack window unavailable; open the main Slack window and retry");
        NSString *name = channelSize ? channelName(channel, channelSize) : nil;
        if (channelSize && !name) return errorMessage("invalid channel name");
        id tab = workspaceSize ? selectWorkspace(app, window, utf8(workspace, workspaceSize)) : nil;
        if (workspaceSize && !tab) return 1;
        if (name && !tab) {
            tab = currentTab(window);
            if (!tab) return errorMessage("show the Slack workspace sidebar and retry");
        }
        ChannelView *view = name ? openChannel(app, window, tab, name) : nil;
        NSString *title = stringAttr(window, @"AXTitle");
        if (name && (!channelOpen(view, title) || !channelContext(app, window, tab)))
            return errorMessage("channel not confirmed; show Home, clear the sidebar filter and check the exact channel name");
        if (!title.length) return errorMessage("open a conversation in Slack.app");
        NSMutableArray *text = [NSMutableArray array];
        if (view) {
            // Slack can replace the empty pane after the header and composer are ready.
            NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 2;
            for (;;) {
                NSUInteger remaining = 12000;
                if (!collect(view.pane, text, nil, nil, nil, 0, &remaining, NSProcessInfo.processInfo.systemUptime + 10))
                    return errorMessage("incomplete channel; retry read");
                if (text.count || NSProcessInfo.processInfo.systemUptime >= deadline) break;
                [NSThread sleepForTimeInterval:0.15];
                view = channelView(window, name);
                if (!channelOpen(view, title) || !stillCurrent(app, window, title) || !channelContext(app, window, tab))
                    return errorMessage("channel changed; retry read");
            }
        }
        BOOL background = inBackground(app);
        id editor = findEditor(app, window, background, view ? nil : text);
        NSString *label = [window isEqual:attribute(editor, @"AXWindow")] ? composerLabel(editor) : nil;
        if (name && label && !channelComposer(name, label))
            return errorMessage("channel composer does not match; wait for Slack to load and retry read");
        if (!text.count && !label) return errorMessage("no accessible text or incomplete window; open one conversation and retry read");
        NSString *draft = label ? draftValue(editor) : nil;
        if (label ? !matches(app, window, editor, title, label, background, tab) :
            (!stillCurrent(app, window, title) || (tab && ![attribute(tab, @"AXSelected") isEqual:@YES])))
            return errorMessage("window changed; retry read");
        NSDictionary *result = @{@"window": title, @"text": text, @"composer": label ?: NSNull.null,
                                 @"draft": draft ?: NSNull.null};
        return outputJSON(result);
    }
}

uint8_t slack_write(const uint8_t *titleBytes, size_t titleSize, const uint8_t *labelBytes, size_t labelSize,
                    const uint8_t *bodyBytes, size_t bodySize, const uint8_t *workspace, size_t workspaceSize,
                    const uint8_t *channel, size_t channelSize) {
    @autoreleasepool {
        NSString *title = utf8(titleBytes, titleSize), *label = utf8(labelBytes, labelSize), *body = utf8(bodyBytes, bodySize);
        if (!title.length || !label.length || !body.length) return errorMessage("missing window, composer or draft");
        id app = slackApplication();
        if (!app) return 1;
        id window = currentWindow(app);
        if (!window) return errorMessage("Slack window unavailable; open the main Slack window and retry");
        // Never switch during a write: Slack can leave the previous composer visible.
        id tab = nil;
        if (workspaceSize) {
            NSString *name = utf8(workspace, workspaceSize);
            tab = uniqueTab(window, name);
            if (![attribute(tab, @"AXSelected") isEqual:@YES] || ![window isEqual:attribute(tab, @"AXWindow")] ||
                !workspaceTitle(title, name))
                return errorMessage("workspace must already be selected; run read --workspace NAME first");
        }
        if (![title isEqualToString:stringAttr(window, @"AXTitle")]) return errorMessage("wrong window; run read again");
        if (channelSize) {
            NSString *name = channelName(channel, channelSize);
            if (!tab) tab = currentTab(window);
            if (!tab) return errorMessage("show the Slack workspace sidebar and retry");
            if (!name || !channelContext(app, window, tab) || !channelComposer(name, label) ||
                !channelOpen(channelView(window, name), title))
                return errorMessage("channel must already be open; run read --channel NAME first");
        }
        BOOL background = inBackground(app);
        id editor = findEditor(app, window, background, nil);
        if (!editor || !matches(app, window, editor, title, label, background, tab))
            return errorMessage("wrong or ambiguous composer; open one message box and run read again");
        if (!canSetValue(editor)) return errorMessage("Slack does not expose a writable message box");
        if (!matches(app, window, editor, title, label, background, tab)) return errorMessage("composer changed; run read again");
        if (![draftValue(editor) isEqualToString:@""]) return errorMessage("draft is not empty or cannot be read");
        // Slack may apply a write after the AX request times out. Retry only the read.
        NSProcessInfo *clock = NSProcessInfo.processInfo;
        NSTimeInterval start = clock.systemUptime;
        AXError status = setValue(editor, body);
        NSTimeInterval deadline = clock.systemUptime + 5;
        while (matches(app, window, editor, title, label, background, tab)) {
            if ([body isEqualToString:stringAttr(editor, @"AXValue")]) {
                NSTimeInterval elapsed = clock.systemUptime - start;
                if (status != kAXErrorSuccess || elapsed >= 1)
                    fprintf(stderr, "slack-app: draft confirmed after %.2fs (AX status %d)\n", elapsed, status);
                return 0;
            }
            if (clock.systemUptime >= deadline) break;
            [NSThread sleepForTimeInterval:0.1];
        }
        fprintf(stderr, "slack-app: draft not confirmed after %.2fs (AX status %d); inspect Slack before retrying\n",
                clock.systemUptime - start, status);
        return 1;
    }
}

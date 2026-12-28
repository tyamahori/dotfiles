#import "mac.h"
#import <AppKit/AppKit.h>

static AXUIElementRef ax(id element) {
    return (__bridge AXUIElementRef)element;
}

static NSString *const slackID = @"com.tinyspeck.slackmacgap";

static BOOL canAccessSlack(void) {
    if (@available(macOS 27.3, *)) {
        // A grant for a different app can make AXIsProcessTrusted() return true.
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionTargetBundleIdentifier: slackID};
        return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    }
    return AXIsProcessTrusted();
}

static void permissionError(void) {
    fputs("slack-app: System Settings > Privacy & Security > ", stderr);
    if (@available(macOS 27.3, *)) {
        fputs("System & App Protection Override: add your terminal (+), then Choose Apps > Slack\n", stderr);
    } else if (@available(macOS 27.0, *)) {
        fputs("Device Control and Data Access: allow your terminal\n", stderr);
    } else {
        fputs("Accessibility: allow your terminal\n", stderr);
    }
}

id slackApplication(void) {
    if (!canAccessSlack()) {
        permissionError();
        return nil;
    }
    NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:slackID];
    NSRunningApplication *app = apps.firstObject;
    if (apps.count != 1 || ![app.bundleURL.path isEqualToString:@"/Applications/Slack.app"]) {
        fputs("slack-app: open one instance of /Applications/Slack.app\n", stderr);
        return nil;
    }
    id root = CFBridgingRelease(AXUIElementCreateApplication(app.processIdentifier));
    if (!root) {
        fputs("slack-app: cannot access Slack.app\n", stderr);
        return nil;
    }
    AXUIElementSetMessagingTimeout(ax(root), 1.0);
    // Electron may not expose its web content until an assistive client requests it.
    if (AXUIElementSetAttributeValue(ax(root), CFSTR("AXManualAccessibility"), kCFBooleanTrue) == kAXErrorAPIDisabled) {
        permissionError();
        return nil;
    }
    return root;
}

id checkedAttribute(id element, NSString *name, BOOL *failed) {
    if (!element || CFGetTypeID((__bridge CFTypeRef)element) != AXUIElementGetTypeID()) {
        if (failed) *failed = YES;
        return nil;
    }
    CFTypeRef value = NULL;
    AXError error = AXUIElementCopyAttributeValue(ax(element), (__bridge CFStringRef)name, &value);
    if (error == kAXErrorSuccess) return CFBridgingRelease(value);
    if (failed && error != kAXErrorNoValue && error != kAXErrorAttributeUnsupported) *failed = YES;
    return nil;
}

BOOL pressElement(id element) {
    return AXUIElementPerformAction(ax(element), kAXPressAction) == kAXErrorSuccess;
}

BOOL canSetValue(id element) {
    Boolean writable = false;
    return AXUIElementIsAttributeSettable(ax(element), kAXValueAttribute, &writable) == kAXErrorSuccess && writable;
}

AXError setValue(id element, NSString *value) {
    return AXUIElementSetAttributeValue(ax(element), kAXValueAttribute, (__bridge CFStringRef)value);
}

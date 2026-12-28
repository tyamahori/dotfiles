#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <assert.h>

// Model a terminal allowed to control one app. A global check alone cannot tell which.
static NSString *allowed;
static Boolean hasAnyGrant(void) { return allowed != nil; }
static Boolean hasGrant(CFDictionaryRef options) API_AVAILABLE(macos(27.3)) {
    NSDictionary *values = (__bridge NSDictionary *)options;
    NSString *target = values[(__bridge NSString *)kAXTrustedCheckOptionTargetBundleIdentifier];
    return target ? [allowed isEqualToString:target] : hasAnyGrant();
}

#define AXIsProcessTrusted hasAnyGrant
#define AXIsProcessTrustedWithOptions hasGrant
#import "../mac.m"

int main(void) {
    @autoreleasepool {
        assert(!canAccessSlack());
        if (@available(macOS 27.3, *)) {
            allowed = @"com.apple.TextEdit";
            assert(!canAccessSlack());
        }
        allowed = @"com.tinyspeck.slackmacgap";
        assert(canAccessSlack());
        puts("slack-app: offline permission checks passed");
    }
}

#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>

// AX elements stay opaque; the offline tests use local objects for the same operations.
id slackApplication(void);
// Unsupported or empty attributes are absent, not failed AX requests.
id checkedAttribute(id element, NSString *name, BOOL *failed);
static inline id attribute(id element, NSString *name) {
    return checkedAttribute(element, name, NULL);
}
BOOL pressElement(id element);
BOOL canSetValue(id element);
AXError setValue(id element, NSString *value);

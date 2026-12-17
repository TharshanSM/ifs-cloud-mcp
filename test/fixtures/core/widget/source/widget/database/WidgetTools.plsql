-----------------------------------------------------------------------------
--  Logical unit: WidgetTools (a utility without DB_PACKAGE_NAME: Widget_Tools_API)
-----------------------------------------------------------------------------

FUNCTION Make_Label (
   order_no_ IN VARCHAR2 ) RETURN VARCHAR2
IS
BEGIN
   RETURN 'W-' || order_no_;
END Make_Label;
